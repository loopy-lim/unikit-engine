#pragma once
#include "desktop-network-api.h"
#ifdef UNIKIT_HERMES_NETWORK
#include "portable/blob.h"
#include "portable/multipart.h"
#include <strings.h>
#include <optional>
#endif
#include <cmath>
#include <cstring>
#include <map>
#include <thread>
#include <vector>

static_assert(sizeof(fb_http_request) == 88 && offsetof(fb_http_request, body_base64) == 80);
static_assert(sizeof(fb_http_header) == 32);
static_assert(sizeof(fb_http_event) == 48 && offsetof(fb_http_event, text) == 32);

class DesktopTransport : public TurboModule, public std::enable_shared_from_this<DesktopTransport> {
  jsi::Runtime *const owner;
  const std::thread::id thread = std::this_thread::get_id();
  const std::vector<std::string_view> events;
  uint32_t listeners = 0;

protected:
  std::function<bool()> active;
  std::unique_ptr<fb_http_client, decltype(&fb_http_close)> client{nullptr, fb_http_close};
  uint32_t retiring = 0;

  DesktopTransport(const char *name, jsi::Runtime &rt, std::shared_ptr<CallInvoker> js, std::function<bool()> active,
                   std::initializer_list<std::string_view> events)
      : TurboModule(name, std::move(js)), owner(&rt), events(events), active(std::move(active)) {
    methodMap_["addListener"] = {1, [](jsi::Runtime &r, TurboModule &m, const jsi::Value *args, size_t) {
      auto &self = static_cast<DesktopTransport &>(m);
      auto event = string(r, args[0], 64);
      if (self.listeners == UINT32_MAX || std::find(self.events.begin(), self.events.end(), event) == self.events.end())
        throw jsi::JSError(r, "Invalid network listener");
      ++self.listeners;
      return jsi::Value::undefined();
    }};
    methodMap_["removeListeners"] = {1, [](jsi::Runtime &r, TurboModule &m, const jsi::Value *args, size_t) {
      auto &count = static_cast<DesktopTransport &>(m).listeners;
      double n = args[0].asNumber();
      if (!(n >= 0 && n <= count && std::trunc(n) == n))
        throw jsi::JSError(r, "Invalid network listener count");
      count -= uint32_t(n);
      return jsi::Value::undefined();
    }};
  }

  void requireOwner(jsi::Runtime &rt) const {
    if (&rt != owner || thread != std::this_thread::get_id())
      throw jsi::JSError(rt, "Networking requires the RN runtime");
  }
  std::vector<jsi::PropNameID> getPropertyNames(jsi::Runtime &rt) override {
    requireOwner(rt);
    return TurboModule::getPropertyNames(rt);
  }
  jsi::Value create(jsi::Runtime &rt, const jsi::PropNameID &name) override {
    requireOwner(rt);
    auto entry = methodMap_.find(name.utf8(rt));
    if (entry == methodMap_.end())
      return jsi::Value::undefined();
    const auto method = entry->second;
    return jsi::Function::createFromHostFunction(rt, name, method.argCount,
        [weak = weak_from_this(), method](jsi::Runtime &r, const jsi::Value &, const jsi::Value *args, size_t n) {
          auto self = weak.lock();
          if (!self)
            throw jsi::JSError(r, "Networking detached");
          self->requireOwner(r);
          if (n != method.argCount)
            throw jsi::JSError(r, "Invalid Networking arguments");
          return method.invoker(r, *self, args, n);
        });
  }
  static std::string string(jsi::Runtime &rt, const jsi::Value &value, size_t limit) {
    auto text = value.asString(rt);
    if (text.length(rt) > limit)
      throw std::invalid_argument("Request string too long");
    auto units = text.utf16(rt);
    if (!jsi::String::strictEquals(rt, text, jsi::String::createFromUtf16(rt, units)))
      throw std::invalid_argument("Invalid request string");
    auto bytes = text.utf8(rt);
    if (bytes.size() > limit)
      throw std::invalid_argument("Request string too long");
    return bytes;
  }
  static fb_http_bytes view(const std::string &value) {
    return {reinterpret_cast<const uint8_t *>(value.data()), value.size()};
  }
  static jsi::String text(jsi::Runtime &rt, const fb_http_event &event) {
    std::u16string value(event.units, u'\0');
    if (event.units)
      std::memcpy(value.data(), event.text, event.units * sizeof(char16_t));
    return jsi::String::createFromUtf16(rt, value);
  }
  struct Headers {
    std::vector<std::pair<std::string, std::string>> storage;
    std::vector<fb_http_header> fields;

    Headers(jsi::Runtime &rt, const jsi::Object &headers) {
      if (headers.isArray(rt) || headers.isFunction(rt))
        throw std::invalid_argument("Invalid headers");
      auto keys = headers.getPropertyNames(rt);
      const auto size = keys.size(rt);
      if (size > 64)
        throw std::invalid_argument("Too many headers");
      storage.reserve(size);
      size_t remaining = 16384;
      for (size_t i = 0; i < size; ++i) {
        auto key = keys.getValueAtIndex(rt, i);
        auto name = string(rt, key, std::min<size_t>(256, remaining));
        remaining -= name.size();
        auto value = string(rt, headers.getProperty(rt, key.asString(rt)), remaining);
        remaining -= value.size();
        auto &[k, v] = storage.emplace_back(std::move(name), std::move(value));
        fields.push_back({view(k), view(v)});
      }
    }
  };
  static void dispatch(jsi::Runtime &rt, const char *name, jsi::Object data) {
    auto target = rt.global().getProperty(rt, "__rctDeviceEventEmitter");
    if (!target.isObject())
      return;
    auto emitter = target.asObject(rt);
    auto fn = emitter.getProperty(rt, "emit");
    if (fn.isObject() && fn.asObject(rt).isFunction(rt))
      fn.asObject(rt).asFunction(rt).callWithThis(rt, emitter, jsi::String::createFromAscii(rt, name), std::move(data));
  }
};

class DesktopNetwork final : public DesktopTransport {
  struct Pending {
    bool started = false;
#ifdef UNIKIT_HERMES_NETWORK
    std::optional<std::string> blobType;
#endif
  };
  std::map<uint32_t, Pending> pending;
  std::string assetRoot;
  uint32_t next = 0;

  bool start(jsi::Runtime &rt, uint32_t id, const jsi::Object &query) {
    auto method = string(rt, query.getProperty(rt, "method"), 8);
    auto url = string(rt, query.getProperty(rt, "url"), 8192);
    auto type = string(rt, query.getProperty(rt, "responseType"), 8);
#ifdef UNIKIT_HERMES_NETWORK
    const bool blob = type == "blob";
    const bool credentials = query.getProperty(rt, "withCredentials").asBool();
#else
    constexpr bool blob = false;
#endif
    if (type != "text" && type != "base64" && !blob) return false;
    bool incremental = query.getProperty(rt, "incrementalUpdates").asBool();
    auto timeout = query.getProperty(rt, "timeout").asNumber();
    if (!(timeout >= 0 && timeout <= 60000))
      return false;
    auto data = query.getPropertyAsObject(rt, "data");
    if (data.isArray(rt) || data.isFunction(rt))
      return false;
    auto names = data.getPropertyNames(rt);
    std::string field;
    if (names.size(rt) > 2)
      return false;
    for (size_t i = 0; i < names.size(rt); ++i) {
      auto key = string(rt, names.getValueAtIndex(rt, i), 32);
      if (key == "trackingName")
        continue;
      if (!field.empty() || key.empty()) return false;
      field = std::move(key);
    }
    const bool write = method == "POST" || method == "PUT" || method == "PATCH";
    if (!field.empty() && !write) return false;
    const bool encoded = field == "base64";
    constexpr size_t limit = 1024 * 1024;
    std::string body;
    Headers headers(rt, query.getPropertyAsObject(rt, "headers"));
    auto &fields = headers.fields;
    if (encoded || field == "string") {
      body = string(rt, data.getProperty(rt, field.c_str()), encoded ? (limit + 2) / 3 * 4 : limit);
    }
#ifdef UNIKIT_HERMES_NETWORK
    std::string mime;
    if (field == "formData") {
      std::tie(body, mime) = encodeMultipart(rt, data.getPropertyAsObject(rt, "formData").asArray(rt), assetRoot);
    } else if (field == "blob") {
      auto value = data.getPropertyAsObject(rt, "blob");
      body = blobBytes(rt, value);
      auto contentType = value.getProperty(rt, "type");
      if (contentType.isString()) mime = string(rt, contentType, 256);
    } else if (!field.empty() && !encoded && field != "string") return false;
    if (!mime.empty()) {
      static const std::string name = "content-type";
      auto it = std::find_if(headers.storage.begin(), headers.storage.end(), [](const auto &entry) {
        return entry.first.size() == name.size() && !strcasecmp(entry.first.c_str(), name.c_str());
      });
      if (it == headers.storage.end()) fields.push_back({view(name), view(mime)});
      else if (field == "formData") fields[it - headers.storage.begin()].value = view(mime);
    }
#else
    if (write && !encoded && field != "string") return false;
#endif
    if (!pending.contains(id) || !active())
      return false;
    if (!client)
      client.reset(fb_http_open());
    const fb_http_request request{view(method), view(url), view(body), fields.data(), fields.size(),
                                  id, uint32_t(std::ceil(timeout)), incremental, type == "base64" || blob, encoded};
#ifdef UNIKIT_HERMES_NETWORK
    if (blob) pending.at(id).blobType.emplace();
    return client && fb_http_start_with_credentials(client.get(), &request, credentials) == 0;
#else
    return client && fb_http_start(client.get(), &request) == 0;
#endif
  }
  static void emit(jsi::Runtime &rt, const char *name, auto &&...args) {
    dispatch(rt, name, jsi::Array::createWithElements(rt, std::forward<decltype(args)>(args)...));
  }
  void finish(jsi::Runtime &rt, uint32_t id, uint32_t kind) {
    if (!pending.erase(id))
      return;
    fb_http_abort(client.get(), id);
    jsi::Value error = jsi::Value::null();
    if (kind != FB_HTTP_DONE)
      error = jsi::String::createFromAscii(rt, kind == FB_HTTP_TIMEOUT ? "Request timed out" : "Network request failed");
    emit(rt, "didCompleteNetworkResponse", double(id), std::move(error), kind == FB_HTTP_TIMEOUT);
  }

public:
  DesktopNetwork(jsi::Runtime &rt, std::shared_ptr<CallInvoker> js, std::function<bool()> active, std::string assets = {})
      : DesktopTransport("Networking", rt, std::move(js), std::move(active),
          {"didSendNetworkData", "didReceiveNetworkResponse", "didReceiveNetworkData",
           "didReceiveNetworkIncrementalData", "didReceiveNetworkDataProgress", "didCompleteNetworkResponse"}),
        assetRoot(std::move(assets)) {
    methodMap_["sendRequest"] = {2, [](jsi::Runtime &r, TurboModule &m, const jsi::Value *args, size_t) {
      auto &self = static_cast<DesktopNetwork &>(m);
      if (!args[0].isObject() || self.next == UINT32_MAX)
        throw jsi::JSError(r, "Invalid request");
      auto cb = args[1].asObject(r).asFunction(r);
      const auto id = ++self.next;
      self.pending.try_emplace(id);
      try {
        cb.call(r, double(id));
      } catch (...) {
        self.pending.erase(id);
        throw;
      }
      bool started = false;
      if (self.active() && self.pending.contains(id)) {
        try {
          started = self.start(r, id, args[0].asObject(r));
        } catch (const std::exception &) {
          started = false;
        }
      }
      if (started)
        self.pending.at(id).started = true;
      else if (self.pending.contains(id))
        fb_http_ready();
      return jsi::Value::undefined();
    }};
    methodMap_["abortRequest"] = {1, [](jsi::Runtime &r, TurboModule &m, const jsi::Value *args, size_t) {
      auto &self = static_cast<DesktopNetwork &>(m);
      double id = args[0].asNumber();
      if (!(id > 0 && id <= UINT32_MAX && id == std::trunc(id)))
        throw jsi::JSError(r, "Invalid request ID");
      if (self.pending.erase(uint32_t(id)))
        fb_http_abort(self.client.get(), uint32_t(id));
      return jsi::Value::undefined();
    }};
    methodMap_["clearCookies"] = {1, [](jsi::Runtime &r, TurboModule &module, const jsi::Value *args, size_t) {
      bool cleared = false;
#ifdef UNIKIT_HERMES_NETWORK
      cleared = fb_http_clear_cookies(static_cast<DesktopNetwork &>(module).client.get()) == 1;
#else
      (void)module;
#endif
      args[0].asObject(r).asFunction(r).call(r, cleared);
      return jsi::Value::undefined();
    }};
  }
  void drain(jsi::Runtime &rt, bool restart) {
    requireOwner(rt);
    const uint32_t limit = next;
    uint32_t previous = 0;
    while (restart || active()) {
      auto it = pending.upper_bound(previous);
      if (it == pending.end() || it->first > limit)
        break;
      previous = it->first;
      if (restart && ++retiring > 1024)
        throw std::runtime_error("Too many requests during surface restart");
      if (restart || !it->second.started)
        finish(rt, previous, FB_HTTP_ERROR);
      else
        ready(rt, previous);
    }
  }
  void ready(jsi::Runtime &rt, uint32_t id) {
    fb_http_event event{};
    std::unique_ptr<fb_http_packet, decltype(&fb_http_release)> packet(
        fb_http_take(client.get(), id, &event), fb_http_release);
    if (!packet)
      return;
    switch (event.kind) {
    case FB_HTTP_HEADERS: {
      jsi::Object headers(rt);
      for (size_t i = 0; i < event.count; ++i) {
        auto [key, value] = event.headers[i];
        headers.setProperty(rt, jsi::String::createFromUtf8(rt, key.data, key.length),
                            jsi::String::createFromUtf8(rt, value.data, value.length));
      }
#ifdef UNIKIT_HERMES_NETWORK
      auto mime = headers.getProperty(rt, "content-type");
      if (pending.at(id).blobType && mime.isString()) pending.at(id).blobType = mime.asString(rt).utf8(rt);
#endif
      emit(rt, "didReceiveNetworkResponse", double(id), double(event.status), std::move(headers), text(rt, event));
      break;
    }
    case FB_HTTP_DATA:
#ifdef UNIKIT_HERMES_NETWORK
      if (auto &type = pending.at(id).blobType; type) {
        emit(rt, "didReceiveNetworkData", double(id), receivedBlob(rt, text(rt, event), *type));
        break;
      }
#endif
      emit(rt, "didReceiveNetworkData", double(id), text(rt, event));
      break;
    case FB_HTTP_INCREMENTAL:
      emit(rt, "didReceiveNetworkIncrementalData", double(id), text(rt, event), double(event.loaded), event.total);
      break;
    case FB_HTTP_PROGRESS:
      emit(rt, "didReceiveNetworkDataProgress", double(id), double(event.loaded), event.total);
      break;
    default:
      finish(rt, id, event.kind);
    }
  }
  void retire(bool restart) {
    client.reset();
    retiring = 0;
    if (!restart)
      pending.clear();
    else if (!pending.empty())
      fb_http_ready();
  }
};
