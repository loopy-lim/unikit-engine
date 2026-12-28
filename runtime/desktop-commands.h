#pragma once
#include "fabric_bridge.h"
#include <react/renderer/core/ShadowNode.h>
#include <cmath>
#include <mutex>
#include <optional>
#include <variant>
#include <vector>

namespace facebook::react {
class DesktopCommands {
public:
  explicit DesktopCommands(bool handleFocus = false) : handleFocus_(handleFocus) {}
  struct Text {
    int32_t tag, count, start, end;
    std::optional<std::string> value;
  };
  struct Focus {
    int32_t tag;
    bool active;
  };
  struct Refresh {
    int32_t tag;
    bool refreshing;
  };
  struct Entry {
    std::weak_ptr<const EventEmitter> emitter;
    std::variant<fb_scroll_command, Text, Refresh, Focus> command;
  };
  void enqueue(const ShadowNode &node, const std::string &name, const folly::dynamic &args) {
    if (handleFocus_ && (name == "focus" || name == "blur")) {
      push({node.getEventEmitter(), Focus{node.getTag(), name == "focus"}}, 0);
      return;
    }
    if (name == "setNativeRefreshing") {
      if (!args.isArray() || args.size() != 1 || !args[0].isBool())
        throw std::invalid_argument("Invalid refresh command");
      push({node.getEventEmitter(), Refresh{node.getTag(), args[0].asBool()}}, 0);
      return;
    }
    if (name == "setTextAndSelection") {
      auto integer = [](const folly::dynamic &v) {
        return v.isNumber() && v.asDouble() >= -1 && v.asDouble() <= INT32_MAX &&
               std::trunc(v.asDouble()) == v.asDouble();
      };
      if (!args.isArray() || args.size() != 4 || !integer(args[0]) || args[0].asDouble() < 0 ||
          !(args[1].isNull() || args[1].isString()) || !integer(args[2]) || !integer(args[3]))
        throw std::invalid_argument("Invalid text command");
      Text command{node.getTag(), int32_t(args[0].asDouble()), int32_t(args[2].asDouble()),
                   int32_t(args[3].asDouble()), std::nullopt};
      if (args[1].isString()) {
        if (args[1].getString().size() > FB_MAX_INPUT_BYTES)
          throw std::length_error("Text command exceeds 1 MiB");
        command.value = args[1].getString();
      }
      const size_t bytes = command.value ? command.value->size() : 0;
      push({node.getEventEmitter(), std::move(command)}, bytes);
      return;
    }
    fb_scroll_command command{};
    command.tag = node.getTag();
    if (name == "flashScrollIndicators") {
      command.action = 2;
    } else if (name == "scrollToEnd") {
      if (!args.isArray() || args.size() != 1 || !args[0].isBool())
        throw std::invalid_argument("Invalid scrollToEnd arguments");
      command.action = 1;
      command.animated = args[0].asBool();
    } else if (name == "scrollTo") {
      if (!args.isArray() || args.size() != 3 || !args[0].isNumber() || !args[1].isNumber() || !args[2].isBool())
        throw std::invalid_argument("Invalid scrollTo arguments");
      command.animated = args[2].asBool();
      command.x = args[0].asDouble();
      command.y = args[1].asDouble();
      if (!std::isfinite(command.x) || !std::isfinite(command.y))
        throw std::invalid_argument("Invalid scroll position");
    } else {
      return;
    }
    push({node.getEventEmitter(), command}, 0);
  }
  std::vector<Entry> take() {
    std::lock_guard guard(mutex_);
    std::vector<Entry> result;
    result.swap(pending_);
    bytes_ = 0;
    return result;
  }
private:
  void push(Entry entry, size_t bytes) {
    std::lock_guard guard(mutex_);
    if (pending_.size() >= 4096 || bytes > 16 * 1024 * 1024 - bytes_)
      throw std::length_error("Desktop command queue full");
    pending_.push_back(std::move(entry));
    bytes_ += bytes;
  }
  const bool handleFocus_;
  std::mutex mutex_;
  std::vector<Entry> pending_;
  size_t bytes_ = 0;
};
}
