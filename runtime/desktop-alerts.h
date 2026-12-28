#pragma once
#include "desktop-platform.h"
#include "fabric_bridge.h"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <deque>
#include <functional>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <thread>
#include <utility>
#include <vector>

class DesktopAlerts final : public TurboModule, public std::enable_shared_from_this<DesktopAlerts> {
  friend class DesktopActionSheets;

  static constexpr size_t kMaxPending = 8;
  static constexpr size_t kMaxButtons = 32;
  static constexpr size_t kMaxTitleBytes = 4096;
  static constexpr size_t kMaxMessageBytes = 16384;
  static constexpr size_t kMaxLabelBytes = 1024;
  static constexpr size_t kMaxThemeBytes = 32;
  static constexpr uint32_t kFlagCancel = 1u;
  static constexpr uint32_t kFlagDestructive = 2u;
  static constexpr uint32_t kFlagPreferred = 4u;
  static constexpr uint32_t kFlagDisabled = 8u;

  enum class Kind { Alert, Sheet, Developer, Metro };
  enum class Phase { Queued, Published, Dismissing, AwaitingDismissal };

  struct EncodedButton {
    uint32_t flags;
    std::string label;
  };

  struct Pending {
    Kind kind;
    uint64_t epoch;
    uint64_t request;
    uint32_t count;
    uint32_t disabledMask;
    Phase phase;
    std::vector<std::string> keys;
    std::optional<jsi::Function> callback;
    std::vector<uint8_t> bytes;
  };

  std::deque<Pending> pending;
  bool metroRequested = false;
  uint64_t serial = 0;

  bool showingMetro() const { return !pending.empty() && pending.front().kind == Kind::Metro; }
  std::shared_ptr<DesktopPreferences> preferences;
  std::function<uint64_t()> currentEpoch;
  jsi::Runtime *owner;
  const std::thread::id thread = std::this_thread::get_id();

  static std::string readText(jsi::Runtime &rt, const jsi::Object &obj, const char *name, size_t limit,
                              const char *typeError, const char *valueError) {
    auto value = obj.getProperty(rt, name);
    if (value.isUndefined() || value.isNull())
      return {};
    if (!value.isString())
      throw jsi::JSError(rt, typeError);
    auto str = value.asString(rt).utf8(rt);
    if (str.size() > limit || str.find('\0') != std::string::npos)
      throw jsi::JSError(rt, valueError);
    return str;
  }

  static size_t parseIndex(jsi::Runtime &rt, const jsi::Value &value, size_t limit, const char *error) {
    if (!value.isNumber())
      throw jsi::JSError(rt, error);
    const double index = value.getNumber();
    if (!std::isfinite(index) || std::trunc(index) != index || index < 0 ||
        index >= static_cast<double>(limit))
      throw jsi::JSError(rt, error);
    return static_cast<size_t>(index);
  }

  static uint32_t readIndexMask(jsi::Runtime &rt, const jsi::Object &obj, const char *name, size_t limit,
                                const char *error) {
    auto raw = obj.getProperty(rt, name);
    if (raw.isUndefined() || raw.isNull())
      return 0;
    if (!raw.isObject() || !raw.asObject(rt).isArray(rt))
      throw jsi::JSError(rt, error);
    auto arr = raw.asObject(rt).asArray(rt);
    const size_t count = arr.size(rt);
    if (count > kMaxButtons)
      throw jsi::JSError(rt, error);
    uint32_t mask = 0;
    for (size_t i = 0; i < count; ++i)
      mask |= uint32_t{1} << parseIndex(rt, arr.getValueAtIndex(rt, i), limit, error);
    return mask;
  }

  void enqueue(jsi::Runtime &rt, Kind kind, const std::string &theme, const std::string &title,
               const std::string &message, const std::vector<EncodedButton> &buttons,
               std::vector<std::string> keys, uint32_t disabledMask, std::optional<jsi::Function> callback) {
    const auto epoch = currentEpoch();
    if (!epoch)
      return;
    if (pending.size() >= kMaxPending + showingMetro() || serial == UINT64_MAX)
      throw jsi::JSError(rt, "Alert queue full");
    const bool dark = theme == "dark" || (theme != "light" && preferences->read().dark == 1);
    const auto count = static_cast<uint32_t>(buttons.size());
    std::vector<uint8_t> data;
    auto word = [&](uint32_t value) {
      for (unsigned shift = 0; shift < 32; shift += 8)
        data.push_back(static_cast<uint8_t>(value >> shift));
    };
    auto string = [&](const std::string &str) {
      word(static_cast<uint32_t>(str.size()));
      data.insert(data.end(), str.begin(), str.end());
    };
    word(kind == Kind::Alert ? 1u : 2u);
    word(dark ? 2u : 1u);
    word(count);
    string(title);
    string(message);
    for (const auto &button : buttons) {
      word(button.flags);
      string(button.label);
    }
    pending.push_back({kind, epoch, ++serial, count, disabledMask, Phase::Queued,
                       std::move(keys), std::move(callback), std::move(data)});
  }

  void show(jsi::Runtime &rt, const jsi::Value *args, size_t count) {
    if (count != 2 || !args[0].isObject() || !args[1].isObject() || !args[1].asObject(rt).isFunction(rt))
      throw jsi::JSError(rt, "Invalid alert arguments");
    auto options = args[0].asObject(rt);
    auto callback = args[1].asObject(rt).asFunction(rt);
    auto text = [&](const jsi::Object &obj, const char *name, size_t limit) -> std::string {
      return readText(rt, obj, name, limit, "Expected alert string", "Invalid alert string");
    };
    auto type = text(options, "type", kMaxThemeBytes);
    if (!type.empty() && type != "default")
      throw jsi::JSError(rt, "Alert text prompts are unsupported");
    auto theme = text(options, "userInterfaceStyle", kMaxThemeBytes);
    auto cancel = text(options, "cancelButtonKey", 10);
    auto destructive = text(options, "destructiveButtonKey", 10);
    auto preferred = text(options, "preferredButtonKey", 10);
    auto raw = options.getProperty(rt, "buttons");
    if (!raw.isNull() && !raw.isUndefined() && (!raw.isObject() || !raw.asObject(rt).isArray(rt)))
      throw jsi::JSError(rt, "Invalid alert buttons");
    auto buttons = raw.isObject() ? raw.asObject(rt).asArray(rt) : jsi::Array(rt, 0);
    const auto n = buttons.size(rt);
    if (n > kMaxButtons)
      throw jsi::JSError(rt, "Too many alert buttons");
    auto title = text(options, "title", kMaxTitleBytes);
    auto message = text(options, "message", kMaxMessageBytes);
    std::vector<std::string> keys;
    std::vector<EncodedButton> encoded;
    if (!n) {
      keys.emplace_back("0");
      encoded.push_back({kFlagCancel, "OK"});
    } else {
      keys.reserve(n);
      encoded.reserve(n);
    }
    for (size_t i = 0; i < n; ++i) {
      auto item = buttons.getValueAtIndex(rt, i).asObject(rt);
      auto names = item.getPropertyNames(rt);
      if (names.size(rt) != 1)
        throw jsi::JSError(rt, "Expected one alert button key");
      auto key = names.getValueAtIndex(rt, 0).asString(rt).utf8(rt);
      if (key.empty() || key.size() > 10 || key.find_first_not_of("0123456789") != std::string::npos ||
          std::find(keys.begin(), keys.end(), key) != keys.end())
        throw jsi::JSError(rt, "Invalid alert button key");
      auto label = text(item, key.c_str(), kMaxLabelBytes);
      if (label.empty())
        throw jsi::JSError(rt, "Missing alert button label");
      const uint32_t flags = (key == cancel ? kFlagCancel : key == destructive ? kFlagDestructive : 0u) |
                             (key == preferred ? kFlagPreferred : 0u);
      encoded.push_back({flags, std::move(label)});
      keys.push_back(std::move(key));
    }
    enqueue(rt, Kind::Alert, theme, title, message, encoded, std::move(keys), 0, std::move(callback));
  }

  void showSheet(jsi::Runtime &rt, const jsi::Value *args, size_t count) {
    if (&rt != owner || std::this_thread::get_id() != thread)
      throw jsi::JSError(rt, "ActionSheetManager requires the RN runtime");
    if (count != 2 || !args[0].isObject() || args[0].asObject(rt).isArray(rt) ||
        args[0].asObject(rt).isFunction(rt) || !args[1].isObject() || !args[1].asObject(rt).isFunction(rt))
      throw jsi::JSError(rt, "Invalid action sheet arguments");
    auto options = args[0].asObject(rt);
    auto callback = args[1].asObject(rt).asFunction(rt);
    auto text = [&](const char *name, size_t limit) -> std::string {
      return readText(rt, options, name, limit, "Expected action sheet string", "Invalid action sheet string");
    };
    auto title = text("title", kMaxTitleBytes);
    auto message = text("message", kMaxMessageBytes);
    auto theme = text("userInterfaceStyle", kMaxThemeBytes);
    auto rawOptions = options.getProperty(rt, "options");
    if (!rawOptions.isObject() || !rawOptions.asObject(rt).isArray(rt))
      throw jsi::JSError(rt, "Invalid action sheet options");
    auto items = rawOptions.asObject(rt).asArray(rt);
    const size_t n = items.size(rt);
    if (!n || n > kMaxButtons)
      throw jsi::JSError(rt, "Invalid action sheet option count");
    std::optional<size_t> cancel;
    auto rawCancel = options.getProperty(rt, "cancelButtonIndex");
    if (!rawCancel.isUndefined() && !rawCancel.isNull())
      cancel = parseIndex(rt, rawCancel, n, "Invalid action sheet cancelButtonIndex");
    const uint32_t destructiveMask =
        readIndexMask(rt, options, "destructiveButtonIndices", n, "Invalid action sheet destructiveButtonIndices");
    const uint32_t disabledMask =
        readIndexMask(rt, options, "disabledButtonIndices", n, "Invalid action sheet disabledButtonIndices");
    if (disabledMask == ((uint64_t{1} << n) - 1))
      throw jsi::JSError(rt, "All action sheet options are disabled");
    std::vector<EncodedButton> encoded;
    encoded.reserve(n);
    for (size_t i = 0; i < n; ++i) {
      auto item = items.getValueAtIndex(rt, i);
      if (!item.isString())
        throw jsi::JSError(rt, "Expected action sheet option string");
      auto label = item.asString(rt).utf8(rt);
      if (label.empty() || label.size() > kMaxLabelBytes || label.find('\0') != std::string::npos)
        throw jsi::JSError(rt, "Invalid action sheet option label");
      const uint32_t bit = uint32_t{1} << i;
      const bool isDestructive = (destructiveMask & bit) != 0;
      const bool isCancel = !isDestructive && cancel && *cancel == i;
      const bool isDisabled = (disabledMask & bit) != 0;
      const uint32_t flags =
          (isDestructive ? kFlagDestructive : isCancel ? kFlagCancel : 0u) | (isDisabled ? kFlagDisabled : 0u);
      encoded.push_back({flags, std::move(label)});
    }
    enqueue(rt, Kind::Sheet, theme, title, message, encoded, {}, disabledMask, std::move(callback));
  }

  void dismissSheet(jsi::Runtime &rt) {
    if (&rt != owner || std::this_thread::get_id() != thread)
      throw jsi::JSError(rt, "ActionSheetManager requires the RN runtime");
    if (pending.empty() || pending.front().kind != Kind::Sheet)
      return;
    if (pending.front().phase == Phase::Queued)
      pending.pop_front();
    else if (pending.front().phase == Phase::Published)
      pending.front().phase = Phase::Dismissing;
  }

  jsi::Value create(jsi::Runtime &rt, const jsi::PropNameID &name) override {
    if (&rt != owner || std::this_thread::get_id() != thread)
      throw jsi::JSError(rt, "AlertManager requires the RN runtime");
    if (name.utf8(rt) != "alertWithArgs")
      return jsi::Value::undefined();
    return jsi::Function::createFromHostFunction(rt, name, 2,
        [weak = weak_from_this(), owner = owner, thread = thread](jsi::Runtime &r, const jsi::Value &,
            const jsi::Value *args, size_t count) {
          if (&r != owner || std::this_thread::get_id() != thread)
            throw jsi::JSError(r, "AlertManager requires the RN runtime");
          if (auto module = weak.lock())
            module->show(r, args, count);
          return jsi::Value::undefined();
        });
  }

public:
  DesktopAlerts(jsi::Runtime &rt, std::shared_ptr<CallInvoker> js,
                std::shared_ptr<DesktopPreferences> state, std::function<uint64_t()> epoch)
      : TurboModule("AlertManager", std::move(js)), preferences(std::move(state)),
        currentEpoch(std::move(epoch)), owner(&rt) {}

  void showDeveloper(jsi::Runtime &rt, const std::vector<std::string> &titles) {
    if (&rt != owner || std::this_thread::get_id() != thread || !pending.empty())
      return;
    std::vector<EncodedButton> buttons;
    for (size_t i = 0; i < titles.size(); ++i)
      buttons.push_back({0, "F" + std::to_string(i + 1) + "  " + titles[i]});
    buttons.push_back({0, "Reload"});
    buttons.push_back({kFlagCancel, "Cancel"});
    enqueue(rt, Kind::Developer, {}, "Developer Menu", {}, buttons, titles, 0, std::nullopt);
  }

  void metroError(bool failed) {
    metroRequested = failed;
    if (!showingMetro())
      return;
    auto &phase = pending.front().phase;
    if (phase != Phase::AwaitingDismissal) {
      metroRequested = false;
      phase = failed ? Phase::Published : Phase::Dismissing;
    }
  }

  void publish(void *context) {
    if (metroRequested && pending.empty() && serial != UINT64_MAX) {
      metroRequested = false;
      enqueue(*owner, Kind::Metro, {}, "Metro update failed", "Check the terminal, fix the error and save again.",
              {{kFlagCancel, "Dismiss"}}, {}, 0, std::nullopt);
    }
    for (auto &dialog : pending) {
      if (dialog.phase == Phase::Dismissing) {
        if (fb_dismiss_sheet(context, dialog.epoch, dialog.request))
          throw std::runtime_error("Unable to dismiss action sheet");
        dialog.phase = Phase::AwaitingDismissal;
      } else if (dialog.phase == Phase::Queued) {
        auto &bytes = dialog.bytes;
        if (fb_show_alert(context, dialog.epoch, dialog.request, bytes.data(), static_cast<uint32_t>(bytes.size())))
          throw std::runtime_error("Unable to display alert");
        bytes.clear();
        dialog.phase = Phase::Published;
      }
      if (dialog.kind == Kind::Metro)
        break;
    }
  }

  void complete(jsi::Runtime &rt, uint64_t epoch, uint64_t request, uint32_t index) {
    if (&rt != owner || std::this_thread::get_id() != thread)
      return;
    if (pending.empty() || pending.front().epoch != epoch || pending.front().request != request)
      return;
    auto &front = pending.front();
    if (index == UINT32_MAX) {
      if ((front.kind == Kind::Sheet || front.kind == Kind::Metro) && front.phase == Phase::AwaitingDismissal)
        pending.pop_front();
      return;
    }
    if (front.phase == Phase::Queued || index >= front.count || (front.disabledMask & (uint32_t{1} << index)))
      return;
    auto result = std::move(front);
    pending.pop_front();
    if (result.kind == Kind::Metro)
      return;
    if (result.kind == Kind::Developer) {
      if (index < result.keys.size())
        DevSettings::press(rt, result.keys[index]);
      else if (index == result.keys.size())
        DevSettings::reload(rt);
    } else if (result.kind == Kind::Sheet)
      result.callback->call(rt, static_cast<double>(index));
    else
      result.callback->call(rt, jsi::String::createFromAscii(rt, result.keys[index]));
  }

  void retire() {
    metroRequested = false;
    pending.clear();
  }
};

class DesktopActionSheets final : public TurboModule,
                                  public std::enable_shared_from_this<DesktopActionSheets> {
  std::shared_ptr<DesktopAlerts> alerts;
  jsi::Runtime *owner;
  const std::thread::id thread = std::this_thread::get_id();

  void requireOwner(jsi::Runtime &rt) const {
    if (&rt != owner || std::this_thread::get_id() != thread)
      throw jsi::JSError(rt, "ActionSheetManager requires the RN runtime");
  }

  static void rejectShare(jsi::Runtime &rt, const jsi::Value *args, size_t count) {
    if (count != 3 || !args[0].isObject() || args[0].asObject(rt).isArray(rt) ||
        args[0].asObject(rt).isFunction(rt) || !args[1].isObject() || !args[1].asObject(rt).isFunction(rt) ||
        !args[2].isObject() || !args[2].asObject(rt).isFunction(rt))
      throw jsi::JSError(rt, "Invalid share action sheet arguments");
    jsi::Object error(rt);
    error.setProperty(rt, "domain", jsi::String::createFromAscii(rt, "RCTErrorDomain"));
    error.setProperty(rt, "code", -1);
    error.setProperty(rt, "message",
                      jsi::String::createFromAscii(rt, "Share action sheet is unsupported on desktop"));
    error.setProperty(rt, "userInfo", jsi::Value::null());
    args[1].asObject(rt).asFunction(rt).call(rt, std::move(error));
  }

  jsi::Value create(jsi::Runtime &rt, const jsi::PropNameID &name) override {
    requireOwner(rt);
    const auto method = name.utf8(rt);
    unsigned arity = 0;
    if (method == "getConstants" || method == "dismissActionSheet")
      arity = 0;
    else if (method == "showActionSheetWithOptions")
      arity = 2;
    else if (method == "showShareActionSheetWithOptions")
      arity = 3;
    else
      return jsi::Value::undefined();
    return jsi::Function::createFromHostFunction(
        rt, name, arity,
        [weak = weak_from_this(), owner = owner, thread = thread, method](
            jsi::Runtime &r, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
          if (&r != owner || std::this_thread::get_id() != thread)
            throw jsi::JSError(r, "ActionSheetManager requires the RN runtime");
          auto module = weak.lock();
          if (!module)
            return jsi::Value::undefined();
          if (method == "getConstants")
            return jsi::Object(r);
          if (method == "showActionSheetWithOptions")
            module->alerts->showSheet(r, args, count);
          else if (method == "dismissActionSheet")
            module->alerts->dismissSheet(r);
          else
            rejectShare(r, args, count);
          return jsi::Value::undefined();
        });
  }

public:
  DesktopActionSheets(jsi::Runtime &rt, std::shared_ptr<CallInvoker> js,
                      std::shared_ptr<DesktopAlerts> state)
      : TurboModule("ActionSheetManager", std::move(js)), alerts(std::move(state)), owner(&rt) {}

  std::vector<jsi::PropNameID> getPropertyNames(jsi::Runtime &rt) override {
    requireOwner(rt);
    std::vector<jsi::PropNameID> names;
    for (auto name : {"getConstants", "showActionSheetWithOptions", "showShareActionSheetWithOptions", "dismissActionSheet"})
      names.push_back(jsi::PropNameID::forAscii(rt, name));
    return names;
  }
};
