#pragma once
#include "desktop-network.h"
#ifdef UNIKIT_HERMES_NETWORK
#include <set>
#endif

static_assert(sizeof(fb_ws_request) == 48 && offsetof(fb_ws_request, headers) == 32);

class DesktopWebSocket final : public DesktopTransport {
  enum class State { Connecting, Open, Closing, Failed };
  std::map<uint32_t, State> sockets;
#ifdef UNIKIT_HERMES_NETWORK
  std::set<uint32_t> blobSockets;
#endif

  static uint32_t socketId(jsi::Runtime &rt, const jsi::Value &value) {
    double id = value.asNumber();
    if (!(id >= 0 && id <= UINT32_MAX && std::trunc(id) == id))
      throw jsi::JSError(rt, "Invalid WebSocket ID");
    return uint32_t(id);
  }
  bool start(jsi::Runtime &rt, uint32_t id, const jsi::Value *args) {
    auto url = string(rt, args[0], 8192);
    std::vector<std::string> names;
    std::vector<fb_http_bytes> protocols;
    if (!args[1].isNull() && !args[1].isUndefined()) {
      auto list = args[1].asObject(rt).asArray(rt);
      const size_t size = list.size(rt);
      if (size > 16)
        return false;
      names.reserve(size);
      for (size_t i = 0; i < size; ++i) {
        names.push_back(string(rt, list.getValueAtIndex(rt, i), 128));
        protocols.push_back(view(names.back()));
      }
    }
    auto options = args[2].asObject(rt);
    if (options.isArray(rt) || options.isFunction(rt))
      return false;
    auto fields = options.getProperty(rt, "headers");
    Headers headers(rt, fields.isUndefined() ? jsi::Object(rt) : fields.asObject(rt));
    if (!active() || sockets.at(id) != State::Connecting)
      return false;
    if (!client)
      client.reset(fb_http_open());
    const fb_ws_request request{view(url), protocols.data(), protocols.size(), headers.fields.data(), headers.fields.size()};
    return client && fb_ws_start(client.get(), id, &request) == 0;
  }
  void reject(uint32_t id) {
    sockets.at(id) = State::Failed;
    fb_http_abort(client.get(), id);
    fb_http_ready();
  }
  template <uint32_t Kind>
  static jsi::Value write(jsi::Runtime &rt, TurboModule &m, const jsi::Value *args, size_t n) {
    auto &self = static_cast<DesktopWebSocket &>(m);
    const auto id = socketId(rt, args[n - 1]);
    auto it = self.sockets.find(id);
    if (!self.active() || it == self.sockets.end() || it->second == State::Closing || it->second == State::Failed)
      return jsi::Value::undefined();
    if (it->second != State::Open) {
      if constexpr (Kind == FB_WS_CLOSE)
        self.reject(id);
      return jsi::Value::undefined();
    }
    uint32_t code = 0;
    std::string payload;
    try {
      constexpr size_t limit = 1024 * 1024;
      if constexpr (Kind == FB_WS_CLOSE) {
        code = socketId(rt, args[0]);
        payload = string(rt, args[1], 123);
        it->second = State::Closing;
      } else if constexpr (Kind != FB_WS_PING) {
        payload = string(rt, args[0], Kind == FB_WS_BINARY ? (limit + 2) / 3 * 4 : limit);
      }
    } catch (const std::exception &) {
      self.reject(id);
      return jsi::Value::undefined();
    }
    if (fb_ws_write(self.client.get(), id, Kind, view(payload), code))
      self.reject(id);
    return jsi::Value::undefined();
  }
  void deliver(jsi::Runtime &rt, uint32_t id, const fb_http_event &event) {
    jsi::Object data(rt);
    data.setProperty(rt, "id", double(id));
    const char *name;
    switch (event.kind) {
    case FB_WS_OPEN:
      if (sockets.at(id) != State::Connecting)
        return;
      sockets.at(id) = State::Open;
      data.setProperty(rt, "protocol", text(rt, event));
      name = "websocketOpen";
      break;
    case FB_WS_BINARY:
    case FB_WS_TEXT:
      if (sockets.at(id) != State::Open)
        return;
      name = "websocketMessage";
#ifdef UNIKIT_HERMES_NETWORK
      if (event.kind == FB_WS_BINARY && blobSockets.contains(id)) {
        data.setProperty(rt, "type", jsi::String::createFromAscii(rt, "blob"));
        data.setProperty(rt, "data", receivedBlob(rt, text(rt, event), ""));
        break;
      }
#endif
      data.setProperty(rt, "type", jsi::String::createFromAscii(rt, event.kind == FB_WS_BINARY ? "binary" : "text"));
      data.setProperty(rt, "data", text(rt, event));
      break;
    default:
      sockets.erase(id);
#ifdef UNIKIT_HERMES_NETWORK
      blobSockets.erase(id);
#endif
      fb_http_abort(client.get(), id);
      if (event.kind == FB_WS_CLOSE) {
        data.setProperty(rt, "code", double(event.status));
        data.setProperty(rt, "reason", text(rt, event));
        name = "websocketClosed";
      } else {
        data.setProperty(rt, "message", jsi::String::createFromAscii(rt, "WebSocket connection failed"));
        name = "websocketFailed";
      }
    }
    dispatch(rt, name, std::move(data));
  }

public:
  DesktopWebSocket(jsi::Runtime &rt, std::shared_ptr<CallInvoker> js, std::function<bool()> active)
      : DesktopTransport("WebSocketModule", rt, std::move(js), std::move(active),
          {"websocketOpen", "websocketMessage", "websocketClosed", "websocketFailed"}) {
    methodMap_["connect"] = {4, [](jsi::Runtime &r, TurboModule &m, const jsi::Value *args, size_t) {
      auto &self = static_cast<DesktopWebSocket &>(m);
      const auto id = socketId(r, args[3]);
      if (!self.sockets.emplace(id, State::Connecting).second)
        throw jsi::JSError(r, "Duplicate WebSocket ID");
      bool started = false;
      try {
        started = self.active() && self.start(r, id, args);
      } catch (const std::exception &) {
        started = false;
      }
      if (!started)
        self.reject(id);
      return jsi::Value::undefined();
    }};
#ifdef UNIKIT_HERMES_NETWORK
    methodMap_["setBlobHandler"] = {2, [](jsi::Runtime &r, TurboModule &m, const jsi::Value *args, size_t) {
      auto &self = static_cast<DesktopWebSocket &>(m);
      auto id = socketId(r, args[0]);
      if (args[1].asBool() && self.sockets.contains(id)) self.blobSockets.insert(id);
      else self.blobSockets.erase(id);
      return jsi::Value::undefined();
    }};
#endif
    methodMap_["send"] = {2, write<FB_WS_TEXT>};
    methodMap_["sendBinary"] = {2, write<FB_WS_BINARY>};
    methodMap_["ping"] = {1, write<FB_WS_PING>};
    methodMap_["close"] = {3, write<FB_WS_CLOSE>};
  }
  void drain(jsi::Runtime &rt, bool restart) {
    requireOwner(rt);
    std::vector<uint32_t> ids;
    ids.reserve(sockets.size());
    for (const auto &[id, state] : sockets)
      ids.push_back(id);
    for (auto id : ids) {
      if (!restart && !active())
        break;
      if (restart && ++retiring > 1024)
        throw std::runtime_error("Too many sockets during surface restart");
      fb_http_event event{};
      if (restart || sockets.at(id) == State::Failed) {
        deliver(rt, id, event);
      } else {
        std::unique_ptr<fb_http_packet, decltype(&fb_http_release)> packet(
            fb_http_take(client.get(), id, &event), fb_http_release);
        if (packet)
          deliver(rt, id, event);
      }
    }
  }
  void retire(bool restart) {
    client.reset();
    retiring = 0;
    if (!restart)
      sockets.clear();
    else if (!sockets.empty())
      fb_http_ready();
  }
};
