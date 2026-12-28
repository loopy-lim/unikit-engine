#pragma once
#include "desktop-picker-api.h"
#include <algorithm>
#include <cctype>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <thread>
#include <unordered_set>
#include <utility>
#include <vector>

class DesktopPicker final : public facebook::react::TurboModule {
  struct FilePayload {
    std::string uri;
    std::optional<std::string> name;
    std::optional<std::string> mimeType;
    std::optional<std::string> error;
    std::optional<int64_t> size;
  };

  struct ResultPayload {
    desktop_picker_status status = DESKTOP_PICKER_ERROR;
    std::string message;
    std::vector<FilePayload> files;
  };

  enum class Response { Legacy, Files, Directory, Export };

  struct Pending {
    Response response;
    facebook::jsi::Function resolve;
    facebook::jsi::Function reject;
  };

  struct State;
  struct Delivery {
    std::shared_ptr<facebook::react::CallInvoker> js;
    std::weak_ptr<State> state;
  };

  struct State {
    desktop_picker *native = nullptr;
    std::optional<Pending> active;
    bool closed = false;
    Delivery delivery;
  };

  facebook::jsi::Runtime *const owner;
  const std::thread::id thread = std::this_thread::get_id();
  std::shared_ptr<State> state = std::make_shared<State>();

  static facebook::jsi::Object makeError(facebook::jsi::Runtime &rt, const char *code,
                                         std::string_view message) {
    auto ctor = rt.global().getPropertyAsFunction(rt, "Error");
    auto err = ctor.callAsConstructor(
                       rt, facebook::jsi::String::createFromUtf8(
                               rt, reinterpret_cast<const uint8_t *>(message.data()),
                               message.size()))
                   .asObject(rt);
    err.setProperty(rt, "code", facebook::jsi::String::createFromAscii(rt, code));
    return err;
  }

  static facebook::jsi::Value rejectPromise(facebook::jsi::Runtime &rt, const char *code,
                                            std::string_view message) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "reject")
        .callWithThis(rt, promise, makeError(rt, code, message));
  }

  static std::string token(facebook::jsi::Runtime &rt, const facebook::jsi::Value &value, size_t limit = 256) {
    if (!value.isString())
      return {};
    const auto source = value.asString(rt);
    if (source.length(rt) > limit)
      return {};
    auto bytes = source.utf8(rt);
    if (bytes.size() > limit || bytes.find('\0') != std::string::npos ||
        !facebook::jsi::String::strictEquals(rt, source, facebook::jsi::String::createFromUtf8(rt, bytes)))
      return {};
    return bytes;
  }

  static bool isMimeTokenChar(unsigned char c) {
    return std::isalnum(c) || c == '-' || c == '.' || c == '+' || c == '_';
  }

  static std::optional<std::string> normalizeMimeType(std::string_view raw) {
    if (raw == "*/*")
      return std::string("*/*");
    const auto slash = raw.find('/');
    if (slash == std::string_view::npos || slash == 0 || slash + 1 >= raw.size() ||
        raw.find('/', slash + 1) != std::string_view::npos)
      return std::nullopt;
    const auto major = raw.substr(0, slash);
    const auto minor = raw.substr(slash + 1);
    for (unsigned char c : major)
      if (!isMimeTokenChar(c))
        return std::nullopt;
    if (minor != "*") {
      for (unsigned char c : minor)
        if (!isMimeTokenChar(c))
          return std::nullopt;
    }
    std::string lowered(raw.size(), '\0');
    std::transform(raw.begin(), raw.end(), lowered.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return lowered;
  }

  struct FileType {
    const char *uti;
    const char *mime;
    const char *extension;
  };

  static const FileType *lookup(std::string_view kind, std::string_view value) {
    static constexpr FileType types[] = {
        {"public.item", "*/*", nullptr},
        {"public.data", "*/*", nullptr},
        {"public.content", "*/*", nullptr},
        {"public.audio", "audio/*", nullptr},
        {"public.comma-separated-values-text", "text/csv", "csv"},
        {"com.microsoft.word.doc", "application/msword", "doc"},
        {"org.openxmlformats.wordprocessingml.document",
         "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx"},
        {"public.image", "image/*", nullptr},
        {"public.json", "application/json", "json"},
        {"com.adobe.pdf", "application/pdf", "pdf"},
        {"public.plain-text", "text/plain", "txt"},
        {"public.utf8-plain-text", "text/plain", "txt"},
        {"public.text", "text/*", nullptr},
        {"com.microsoft.powerpoint.ppt", "application/vnd.ms-powerpoint", "ppt"},
        {"org.openxmlformats.presentationml.presentation",
         "application/vnd.openxmlformats-officedocument.presentationml.presentation", "pptx"},
        {"public.movie", "video/*", nullptr},
        {"com.microsoft.excel.xls", "application/vnd.ms-excel", "xls"},
        {"org.openxmlformats.spreadsheetml.sheet",
         "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"},
        {"public.zip-archive", "application/zip", "zip"},
        {"public.png", "image/png", "png"},
        {"public.jpeg", "image/jpeg", "jpg"},
        {"com.compuserve.gif", "image/gif", "gif"},
        {"org.webmproject.webp", "image/webp", "webp"},
        {"public.svg-image", "image/svg+xml", "svg"},
        {"public.mp3", "audio/mpeg", "mp3"},
        {"public.mpeg-4", "video/mp4", "mp4"},
        {"public.html", "text/html", "html"},
        {"public.xml", "application/xml", "xml"},
        {"public.rtf", "application/rtf", "rtf"},
        {"public.tar-archive", "application/x-tar", "tar"},
        {"org.gnu.gnu-zip-archive", "application/gzip", "gz"},
    };
    if (kind == "extension" && value == "jpeg")
      value = "jpg";
    for (const auto &type : types) {
      if ((kind == "UTType" && value == type.uti) ||
          (kind == "mimeType" && type.extension && value == type.mime) ||
          (kind == "extension" && type.extension && value == type.extension))
        return &type;
    }
    return nullptr;
  }

  static facebook::jsi::Value optionalText(facebook::jsi::Runtime &rt, const char *text) {
    return text ? facebook::jsi::Value(facebook::jsi::String::createFromUtf8(rt, text))
                : facebook::jsi::Value::null();
  }

  static facebook::jsi::Value knownType(facebook::jsi::Runtime &rt, TurboModule &,
                                       const facebook::jsi::Value *args, size_t count) {
    const FileType *type = nullptr;
    if (count == 2) {
      const auto kind = token(rt, args[0]);
      auto value = token(rt, args[1]);
      if (kind != "UTType")
        std::transform(value.begin(), value.end(), value.begin(), [](unsigned char c) { return std::tolower(c); });
      type = lookup(kind, value);
    }
    facebook::jsi::Object result(rt);
    result.setProperty(rt, "isKnown", type != nullptr);
    result.setProperty(rt, "preferredFilenameExtension", optionalText(rt, type ? type->extension : nullptr));
    result.setProperty(rt, "mimeType", optionalText(rt, type && type->extension ? type->mime : nullptr));
    result.setProperty(rt, "UTType", optionalText(rt, type ? type->uti : nullptr));
    return result;
  }

  static void onNativeResult(void *user, const desktop_picker_result *nativeResult) {
    if (!user || !nativeResult)
      return;
    auto *delivery = static_cast<Delivery *>(user);
    ResultPayload payload;
    payload.status = nativeResult->status;
    payload.message = nativeResult->message ? nativeResult->message : "Document picker failed";
    if (nativeResult->status == DESKTOP_PICKER_OK && nativeResult->files) {
      payload.files.reserve(nativeResult->file_count);
      for (size_t i = 0; i < nativeResult->file_count; ++i) {
        const auto &src = nativeResult->files[i];
        FilePayload dst;
        dst.uri = src.uri ? src.uri : "";
        if (src.name)
          dst.name = src.name;
        if (src.mime_type)
          dst.mimeType = src.mime_type;
        if (src.error)
          dst.error = src.error;
        if (src.has_size)
          dst.size = src.size;
        payload.files.push_back(std::move(dst));
      }
    }
    auto js = delivery->js;
    auto weak = delivery->state;
    js->invokeAsync([weak, payload = std::move(payload)](facebook::jsi::Runtime &rt) {
      auto current = weak.lock();
      if (!current || current->closed || !current->active)
        return;
      auto pending = std::move(*current->active);
      current->active.reset();
      if (payload.status == DESKTOP_PICKER_OK) {
        if (pending.response == Response::Directory) {
          if (payload.files.size() != 1) {
            pending.reject.call(rt, makeError(rt, "INVALID_DATA_RETURNED", "Expected one directory"));
            return;
          }
          facebook::jsi::Object item(rt);
          item.setProperty(rt, "uri", facebook::jsi::String::createFromUtf8(rt, payload.files.front().uri));
          pending.resolve.call(rt, std::move(item));
          return;
        }
        facebook::jsi::Array results(rt, payload.files.size());
        for (size_t i = 0; i < payload.files.size(); ++i) {
          const auto &file = payload.files[i];
          facebook::jsi::Object item(rt);
          item.setProperty(rt, "uri", facebook::jsi::String::createFromUtf8(rt, file.uri));
          item.setProperty(
              rt, "name",
              file.name ? facebook::jsi::Value(facebook::jsi::String::createFromUtf8(rt, *file.name))
                        : facebook::jsi::Value::null());
          if (pending.response == Response::Export) {
            item.setProperty(rt, "error", optionalText(rt, file.error ? file.error->c_str() : nullptr));
            results.setValueAtIndex(rt, i, std::move(item));
            continue;
          }
          if (pending.response == Response::Legacy) {
            item.setProperty(rt, "fileCopyUri", facebook::jsi::Value::null());
          } else {
            const auto *type = file.mimeType ? lookup("mimeType", *file.mimeType) : nullptr;
            item.setProperty(rt, "nativeType", optionalText(rt, type ? type->uti : nullptr));
            item.setProperty(rt, "error", facebook::jsi::Value::null());
            item.setProperty(rt, "isVirtual", false);
            item.setProperty(rt, "convertibleToMimeTypes", facebook::jsi::Value::null());
          }
          item.setProperty(rt, "type",
                           file.mimeType
                               ? facebook::jsi::Value(
                                     facebook::jsi::String::createFromUtf8(rt, *file.mimeType))
                               : facebook::jsi::Value::null());
          item.setProperty(rt, "size",
                           file.size ? facebook::jsi::Value(static_cast<double>(*file.size))
                                     : facebook::jsi::Value::null());
          results.setValueAtIndex(rt, i, std::move(item));
        }
        pending.resolve.call(rt, std::move(results));
        return;
      }
      const char *code = "FAILED_TO_SHOW_PICKER";
      if (payload.status == DESKTOP_PICKER_CANCELED)
        code = pending.response == Response::Legacy ? "DOCUMENT_PICKER_CANCELED" : "OPERATION_CANCELED";
      else if (payload.status == DESKTOP_PICKER_INVALID_DATA)
        code = "INVALID_DATA_RETURNED";
      else if (payload.status == DESKTOP_PICKER_UNAVAILABLE)
        code = "PICKER_UNAVAILABLE";
      pending.reject.call(rt, makeError(rt, code, payload.message));
    });
  }

  void requireOwner(facebook::jsi::Runtime &rt) const {
    if (&rt != owner || std::this_thread::get_id() != thread)
      throw facebook::jsi::JSError(rt, "Document picker requires the RN runtime");
  }

  facebook::jsi::Value writeDocuments(facebook::jsi::Runtime &rt, const facebook::jsi::Value *args,
                                      size_t count) {
    requireOwner(rt);
    if (count != 1 || !args[0].isObject())
      return rejectPromise(rt, "INVALID_OPTIONS", "Expected export options");
    auto options = args[0].asObject(rt);
    if (options.isArray(rt) || options.isFunction(rt))
      return rejectPromise(rt, "INVALID_OPTIONS", "Expected export options");
    auto object = rt.global().getPropertyAsObject(rt, "Object");
    auto descriptor = object.getPropertyAsFunction(rt, "getOwnPropertyDescriptor");
    auto hasOwn = object.getPropertyAsFunction(rt, "hasOwn");
    auto field = [&](const facebook::jsi::Object &item, const char *key) {
      auto property = descriptor.call(rt, item, facebook::jsi::String::createFromAscii(rt, key));
      if (!property.isObject())
        return facebook::jsi::Value::undefined();
      auto data = hasOwn.call(rt, property, facebook::jsi::String::createFromAscii(rt, "value"));
      if (!data.isBool() || !data.getBool())
        return facebook::jsi::Value::undefined();
      return property.asObject(rt).getProperty(rt, "value");
    };
    auto copy = field(options, "copy");
    if (!copy.isBool() || !copy.getBool())
      return rejectPromise(rt, "UNSUPPORTED_MODE", "Saving requires copy: true");
    auto sources = field(options, "sourceUris");
    if (!sources.isObject() || !sources.asObject(rt).isArray(rt))
      return rejectPromise(rt, "INVALID_OPTIONS", "Expected an array of file URLs");
    auto uris = sources.asObject(rt).asArray(rt);
    if (uris.size(rt) != 1)
      return rejectPromise(rt, "UNSUPPORTED_OPERATION", "Export one file at a time");
    auto uri = token(rt, field(uris, "0"), 16384);
    if (!uri.starts_with("file:///"))
      return rejectPromise(rt, "INVALID_OPTIONS", "Expected one local file URL");
    return show(rt, DESKTOP_PICKER_FILE, Response::Export, {}, std::move(uri));
  }

  facebook::jsi::Value pick(facebook::jsi::Runtime &rt, const facebook::jsi::Value *args,
                            size_t count, bool directory = false) {
    requireOwner(rt);
    if (count != 1 || !args[0].isObject())
      return rejectPromise(rt, "INVALID_OPTIONS", "Expected DocumentPicker options object");

    auto options = args[0].asObject(rt);

    auto modeVal = options.getProperty(rt, "mode");
    if (modeVal.isUndefined() || modeVal.isNull())
      return rejectPromise(
          rt, "UNSUPPORTED_MODE",
          "DocumentPicker requires mode: 'open' on Linux desktop; default 'import' copy mode is not supported");
    const auto mode = token(rt, modeVal);
    if (mode == "import")
      return rejectPromise(
          rt, "UNSUPPORTED_MODE",
          "DocumentPicker mode 'import' is not supported on Linux desktop; use mode: 'open'");
    if (mode != "open")
      return rejectPromise(rt, "INVALID_OPTIONS", "Invalid DocumentPicker mode");

    auto copyToVal = options.getProperty(rt, "copyTo");
    if (!copyToVal.isUndefined() && !copyToVal.isNull())
      return rejectPromise(rt, "UNSUPPORTED_OPTION",
                           "DocumentPicker copyTo option is not supported on Linux desktop");

    const auto response = directory ? Response::Directory
                                    : options.hasProperty(rt, "allowVirtualFiles") ? Response::Files : Response::Legacy;
    for (const auto *key : {"requestLongTermAccess", "allowVirtualFiles"}) {
      auto flag = options.getProperty(rt, key);
      if (!flag.isUndefined() && !flag.isBool())
        return rejectPromise(rt, "INVALID_OPTIONS", "Expected a boolean picker option");
      if (flag.isBool() && flag.getBool())
        return rejectPromise(rt, "UNSUPPORTED_OPTION", "Long-term access and virtual files are not supported");
    }
    bool multiple = false;
    auto multiVal = options.getProperty(rt, "allowMultiSelection");
    if (!multiVal.isUndefined() && !multiVal.isNull()) {
      if (!multiVal.isBool())
        return rejectPromise(rt, "INVALID_OPTIONS",
                             "DocumentPicker allowMultiSelection must be a boolean");
      multiple = multiVal.getBool();
    }

    auto selection = multiple ? DESKTOP_PICKER_FILES : DESKTOP_PICKER_FILE;
    bool allFiles = false;
    std::vector<std::string> mimeTypes;
    std::unordered_set<std::string> seen;
    auto typeVal = options.getProperty(rt, "type");
    if (!typeVal.isObject() || !typeVal.asObject(rt).isArray(rt))
      return rejectPromise(rt, "INVALID_OPTIONS", "DocumentPicker type must be a non-empty array");
    auto typeArray = typeVal.asObject(rt).asArray(rt);
    const size_t typeCount = typeArray.size(rt);
    if (typeCount == 0 || typeCount > 64)
      return rejectPromise(rt, "INVALID_OPTIONS", "DocumentPicker type count is invalid");

    for (size_t i = 0; i < typeCount; ++i) {
      const auto raw = token(rt, typeArray.getValueAtIndex(rt, i));
      if (raw.empty())
        return rejectPromise(rt, "INVALID_OPTIONS", "DocumentPicker type entry is invalid");
      if (raw == "public.folder") {
        if (multiple || typeCount != 1 || response == Response::Files)
          return rejectPromise(rt, "UNSUPPORTED_OPERATION", "Select one directory without file filters");
        selection = DESKTOP_PICKER_DIRECTORY;
        continue;
      }
      auto type = lookup("UTType", raw);
      auto mapped = type ? std::optional<std::string>(type->mime) : normalizeMimeType(raw);
      if (!mapped)
        return rejectPromise(rt, "UNSUPPORTED_TYPE",
                             "Unsupported DocumentPicker MIME or UTI filter");
      if (*mapped == "*/*")
        allFiles = true;
      else if (seen.insert(*mapped).second)
        mimeTypes.push_back(std::move(*mapped));
    }
    if (directory && selection != DESKTOP_PICKER_DIRECTORY)
      return rejectPromise(rt, "INVALID_OPTIONS", "Expected a folder selection");
    if (allFiles)
      mimeTypes.clear();
    return show(rt, selection, response, std::move(mimeTypes));
  }

  facebook::jsi::Value show(facebook::jsi::Runtime &rt, desktop_picker_mode selection, Response response,
                            std::vector<std::string> mimeTypes, std::string source = {}) {
    if (state->closed)
      return rejectPromise(rt, "PICKER_UNAVAILABLE", "Document picker is closed");
    if (state->active)
      return rejectPromise(rt, "ASYNC_OP_IN_PROGRESS",
                           "Another document picker operation is already in progress");

    auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
    auto weak = std::weak_ptr<State>(state);
    auto executor = facebook::jsi::Function::createFromHostFunction(
        rt, facebook::jsi::PropNameID::forAscii(rt, "desktopPickDocument"), 2,
        [weak, selection, response, mimeTypes = std::move(mimeTypes), source = std::move(source)](
            facebook::jsi::Runtime &rt, const facebook::jsi::Value &,
            const facebook::jsi::Value *pArgs, size_t pCount) {
          if (pCount != 2)
            throw facebook::jsi::JSError(rt, "Invalid DocumentPicker Promise executor");
          auto resolve = pArgs[0].asObject(rt).asFunction(rt);
          auto reject = pArgs[1].asObject(rt).asFunction(rt);
          auto current = weak.lock();
          if (!current || current->closed)
            return reject.call(rt, makeError(rt, "PICKER_UNAVAILABLE", "Document picker is closed"));
          if (current->active)
            return reject.call(
                rt, makeError(rt, "ASYNC_OP_IN_PROGRESS",
                              "Another document picker operation is already in progress"));
          const uint32_t parentXid = fb_picker_parent();
          if (!current->native) {
            current->native = desktop_picker_create(fb_picker_export, fb_picker_release);
            if (!current->native)
              return reject.call(
                  rt, makeError(rt, "PICKER_UNAVAILABLE", "Unable to start desktop file picker"));
          }
          std::vector<const char *> rawFilters;
          rawFilters.reserve(mimeTypes.size());
          for (const auto &mime : mimeTypes)
            rawFilters.push_back(mime.c_str());

          current->active.emplace(Pending{response, std::move(resolve), std::move(reject)});
          const auto status = response == Response::Export
              ? desktop_picker_save_copy(current->native, parentXid, source.c_str(), onNativeResult, &current->delivery)
              : desktop_picker_open(current->native, parentXid, selection, rawFilters.data(), rawFilters.size(),
                                    onNativeResult, &current->delivery);
          if (status != 0) {
            auto failed = std::move(*current->active);
            current->active.reset();
            return failed.reject.call(
                rt, makeError(rt, "PICKER_UNAVAILABLE", "Unable to start desktop file picker"));
          }
          return facebook::jsi::Value::undefined();
        });
    return promise.callAsConstructor(rt, executor);
  }

public:
  DesktopPicker(facebook::jsi::Runtime &rt, std::shared_ptr<facebook::react::CallInvoker> js)
      : TurboModule("RNDocumentPicker", js), owner(&rt) {
    state->delivery = Delivery{std::move(js), state};
    methodMap_["getConstants"] = {
        0, [](facebook::jsi::Runtime &rt, TurboModule &, const facebook::jsi::Value *, size_t) {
          return facebook::jsi::Value(facebook::jsi::Object(rt));
        }};
    methodMap_["pick"] = {
        1, [](facebook::jsi::Runtime &rt, TurboModule &module, const facebook::jsi::Value *args,
              size_t count) { return static_cast<DesktopPicker &>(module).pick(rt, args, count); }};
    methodMap_["releaseSecureAccess"] = {
        1, [](facebook::jsi::Runtime &rt, TurboModule &, const facebook::jsi::Value *args,
              size_t count) {
          if (count != 1 || !args[0].isObject() || !args[0].asObject(rt).isArray(rt))
            return rejectPromise(rt, "INVALID_OPTIONS", "Expected array of URIs");
          return rejectPromise(rt, "UNSUPPORTED_OPERATION",
                               "releaseSecureAccess is not supported on Linux desktop");
        }};
    methodMap_["pickDirectory"] = {
        1, [](facebook::jsi::Runtime &rt, TurboModule &module, const facebook::jsi::Value *args,
              size_t count) { return static_cast<DesktopPicker &>(module).pick(rt, args, count, true); }};
    methodMap_["isKnownType"] = {2, knownType};
    methodMap_["writeDocuments"] = {
        1, [](facebook::jsi::Runtime &rt, TurboModule &module, const facebook::jsi::Value *args,
              size_t count) { return static_cast<DesktopPicker &>(module).writeDocuments(rt, args, count); }};
  }

  ~DesktopPicker() { close(); }

  void close(bool restart = false) {
    state->closed = true;
    state->active.reset();
    if (auto *native = std::exchange(state->native, nullptr))
      desktop_picker_close(native);
    if (restart) {
      auto fresh = std::make_shared<State>();
      fresh->delivery = Delivery{state->delivery.js, fresh};
      state = std::move(fresh);
    }
  }
};
