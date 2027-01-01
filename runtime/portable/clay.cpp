#include "host.h"
#include "UnikitJSIBridge.hpp"
#include <hermes/hermes.h>
#include <folly/json.h>
#include <sys/eventfd.h>
#include <sys/utsname.h>
#include <poll.h>
#include <unistd.h>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <iostream>
#include <utility>

using folly::dynamic;
namespace jsi = facebook::jsi;
std::string clayCommit(Scene &scene, size_t &wireBytes);
void installNumberFormat(jsi::Runtime &);
extern "C" void unikit_font_alias(const char *, const char *);
extern "C" bool unikit_register_fonts(const char *, void (*)(const char *, const char *));
extern "C" size_t unikit_grapheme_bytes(const char *, size_t, bool);
extern "C" bool unikit_clipboard_write(const char *, size_t);
extern "C" bool unikit_clipboard_read(void *, void (*)(void *, const char *, size_t));
std::function<void()> installNetwork(jsi::Runtime &, std::shared_ptr<facebook::react::CallInvoker>, const std::string &);

namespace {
using Clock = std::chrono::steady_clock;
using namespace std::chrono_literals;

std::optional<std::string> readClipboard() {
  std::string value;
  if (!unikit_clipboard_read(&value, [](void *out, const char *bytes, size_t len) {
        static_cast<std::string *>(out)->assign(bytes, len);
      })) return {};
  return value;
}

void focus(Host &host, int tag) {
  auto &scene = host.scene;
  if (scene.activeInput == tag) return;
  if (scene.activeInput) {
    auto &node = scene.nodes.at(scene.activeInput);
    node.preedit.clear();
    int end = utf16Units(node.text);
    host.edit(scene.activeInput, 4, {}, end, end);
  }
  if (!tag || !scene.nodes.contains(tag)) return;
  auto &node = scene.nodes.at(tag);
  if (node.props.kind != 6 || !node.props.input_limit) return;
  int units = utf16Units(node.text);
  node.start = node.start < 0 ? units : std::min(node.start, units);
  node.end = std::clamp(node.end, node.start, units);
  host.edit(tag, 1, {}, node.start, node.end);
}

void preedit(Host &host, std::string value) {
  auto &scene = host.scene;
  if (!scene.activeInput) return;
  auto &node = scene.nodes.at(scene.activeInput);
  if ((node.props.input_flags & 2) || !node.props.input_limit || value.size() > FB_MAX_INPUT_BYTES) value.clear();
  if (node.preedit == value) return;
  node.preedit = std::move(value);
  scene.changed(scene.activeInput);
}

void key(Host &host, const std::string &key, std::string text, bool shift) {
  int tag = host.scene.activeInput;
  if (!tag) return;
  auto &node = host.scene.nodes.at(tag);
  auto &p = node.props;
  if (!p.input_limit) return;
  auto value = node.text;
  int units = utf16Units(value);
  int start = std::clamp(node.start, 0, units), end = std::clamp(node.end, start, units);
  auto [first, last] = node.selectionBytes();
  if (key == "SelectAll" || key == "ArrowLeft" || key == "ArrowRight" || key == "Home" || key == "End") {
    int anchor = node.caretAtStart ? end : start;
    auto cursor = node.caretAtStart ? first : last;
    if (key == "SelectAll") {
      anchor = 0;
      cursor = value.size();
      shift = true;
    } else if (key == "Home") cursor = 0;
    else if (key == "End") cursor = value.size();
    else if (!shift && first != last) cursor = key == "ArrowLeft" ? first : last;
    else if (key == "ArrowLeft") cursor -= unikit_grapheme_bytes(value.data(), cursor, true);
    else cursor += unikit_grapheme_bytes(value.data() + cursor, value.size() - cursor, false);
    int next = utf16Units(value.substr(0, cursor));
    if (!shift) anchor = next;
    node.caretAtStart = next < anchor;
    node.start = std::min(anchor, next);
    node.end = std::max(anchor, next);
    host.scene.changed(tag);
    host.edit(tag, 5, {}, node.start, node.end);
    return;
  }
  if (key == "Paste") {
    auto content = readClipboard();
    if (!content || content->empty()) return;
    text = std::move(*content);
    if (!(p.input_flags & 1)) {
      std::erase(text, '\r');
      std::replace(text.begin(), text.end(), '\n', ' ');
    }
    if (text.empty()) return;
  } else if (key == "Copy" || key == "Cut") {
    if (start == end || (p.input_flags & 2)) return;
    text.clear();
  } else if (key == "Enter") {
    auto flags = p.input_flags;
    if (flags & 12) {
      host.edit(tag, 3, {}, start, end);
      if (flags & 8) focus(host, 0);
      return;
    }
    if (!(flags & 1)) return;
    text = "\n";
  } else if (key == "Backspace" || key == "Delete") {
    text.clear();
  } else if (text.empty() || static_cast<unsigned char>(text[0]) < 32) return;
  if (key == "Copy" || key == "Cut") {
    if (!unikit_clipboard_write(value.data() + first, last - first) || key == "Copy") return;
  }
  if (first == last) {
    if (key == "Backspace") first -= unikit_grapheme_bytes(value.data(), first, true);
    if (key == "Delete") last += unikit_grapheme_bytes(value.data() + last, value.size() - last, false);
  }
  value.replace(first, last - first, text);
  if (value.size() > FB_MAX_INPUT_BYTES || utf16Units(value) > p.input_limit) return;
  node.caretAtStart = false;
  node.start = node.end = utf16Units(value.substr(0, first + text.size()));
  host.edit(tag, 2, std::move(value), node.start, node.end);
}

void input(Host &host, const dynamic &msg) {
  auto &type = msg.at("type").getString();
  auto number = [&](const char *name) { return float(msg.at(name).asDouble()); };
  if (type == "image") host.imageReady(msg.at("id").asInt(), msg.at("width").asInt(), msg.at("height").asInt());
  else if (type == "size") host.resize(number("width"), number("height"), number("scale"));
  else if (type == "focus") {
    bool active = msg.at("active").asBool();
    if (!active) {
      preedit(host, {});
      host.gesturePointer("cancel", 0, 0);
    }
    host.appState(active ? "active" : "inactive");
  } else if (type == "appearance") host.appearance(msg.at("dark").asBool());
  else if (type == "wheel") {
    host.gesturePointer("cancel", number("x"), number("y"));
    host.scroll(number("x"), number("y"), number("dx"), number("dy"));
  }
  else if (type == "pointer") {
    auto x = number("x"), y = number("y");
    auto &phase = msg.at("phase").getString();
    if (phase == "down" && host.scene.activeInput) {
      auto hit = host.scene.hit(x, y);
      if (!hit || hit->tag != host.scene.activeInput) focus(host, 0);
    }
    host.gesturePointer(phase, x, y);
  } else if (type == "preedit") preedit(host, msg.at("text").getString());
  else if (type == "key" || type == "ime") {
    preedit(host, {});
    auto name = type == "key" ? msg.at("key").getString() : std::string{};
    auto text = msg.at("text").getString();
    int tag = host.scene.activeInput;
    if (tag && type == "key") {
      if (name == "Backspace") host.edit(tag, 6, {}, 0, 0);
      else if (name == "Enter") host.edit(tag, 6, "\n", 0, 0);
      else if (!text.empty() && static_cast<unsigned char>(text[0]) >= 32 && name != "Delete")
        host.edit(tag, 6, text, 0, 0);
      if (host.scene.activeInput != tag) return;
    }
    key(host, name, std::move(text), msg.getDefault("shift", false).asBool());
  } else throw std::runtime_error("Unknown window event");
}

void run(const char *app, std::string dir, const char *storage) {
  int output = dup(STDOUT_FILENO);
  if (output < 0 || dup2(STDERR_FILENO, STDOUT_FILENO) < 0) throw std::runtime_error("Cannot isolate Hermes console");
  auto send = [output](std::string message) {
    message += '\n';
    size_t pos = 0;
    while (pos < message.size()) {
      auto n = write(output, message.data() + pos, message.size() - pos);
      if (n < 0 && errno == EINTR) continue;
      if (n <= 0) throw std::runtime_error("Window channel closed");
      pos += n;
    }
  };
  auto config = hermes::vm::RuntimeConfig::Builder().withMicrotaskQueue(true).build();
  auto rt = facebook::hermes::makeHermesRuntime(config);
  installNumberFormat(*rt);
  auto deadline = Clock::time_point::max();
  rt->global().setProperty(*rt, "__unikitScheduleFrame", jsi::Function::createFromHostFunction(*rt,
      jsi::PropNameID::forAscii(*rt, "__unikitScheduleFrame"), 2,
      [&](auto &, const auto &, const auto *args, size_t count) {
        double ms = count ? args[0].asNumber() : INFINITY;
        deadline = std::isfinite(ms) ? Clock::now() + std::chrono::milliseconds(int(std::clamp(std::ceil(ms), 1., 2147483647.))) : Clock::time_point::max();
        if (count > 1 && args[1].getBool()) deadline = Clock::now() + 16ms;
        return jsi::Value::undefined();
      }));
  struct utsname os{};
  uname(&os);
  rt->global().setProperty(*rt, "__unikitOSVersion", jsi::String::createFromUtf8(*rt, os.release));
  rt->global().setProperty(*rt, "__unikitSystemName", "Linux");
  int wake = eventfd(0, EFD_NONBLOCK | EFD_CLOEXEC);
  if (wake < 0) throw std::runtime_error("Cannot create Hermes wake channel");
  auto notify = [wake] { eventfd_write(wake, 1); };
  Host::Install install = [](jsi::Runtime &runtime, std::shared_ptr<facebook::react::CallInvoker> queue, const std::string &assets) -> std::function<void()> {
    if (!unikit_register_fonts(assets.c_str(), unikit_font_alias)) throw std::runtime_error("Cannot register bundled fonts");
    auto shutdown = installNetwork(runtime, queue, assets);
    unikit_bridge::installUnikitJSIWithInvoker(runtime, std::move(queue));
    return [shutdown] {
      shutdown();
      unikit_bridge::invalidateUnikitJSI();
    };
  };
  std::unique_ptr<Host> host;
  std::string pending;
  bool keyboard = false, patches = false;
  size_t wireBytes = 0;
  auto frame = Clock::now();
  for (;;) {
    pollfd fds[] = {{STDIN_FILENO, POLLIN, 0}, {wake, POLLIN, 0}};
    auto next = host && host->moving() ? std::min(deadline, frame) : deadline;
    int timeout = next == Clock::time_point::max() ? -1 : int(std::max(0ms, std::chrono::ceil<std::chrono::milliseconds>(next - Clock::now())).count());
    if (poll(fds, 2, timeout) < 0) {
      if (errno == EINTR) continue;
      throw std::runtime_error("Hermes window poll failed");
    }
    if (fds[1].revents) {
      eventfd_t count;
      eventfd_read(wake, &count);
      if (host) host->drainPendingTasks();
    }
    if (fds[0].revents) {
      char chunk[8192];
      auto n = read(STDIN_FILENO, chunk, sizeof(chunk));
      if (!n) break;
      if (n < 0) {
        if (errno == EINTR) continue;
        throw std::runtime_error("Hermes window read failed");
      }
      pending.append(chunk, n);
      if (pending.size() > 8 * 1024 * 1024) throw std::runtime_error("Window event too large");
      for (auto end = pending.find('\n'); end != std::string::npos; end = pending.find('\n')) {
        auto msg = folly::parseJson(pending.substr(0, end));
        pending.erase(0, end + 1);
        if (!host) {
          if (msg.at("type") != "size") throw std::runtime_error("Expected window dimensions");
          patches = msg.getDefault("patches", false).asBool();
          rt->global().setProperty(*rt, "__unikitDark", msg.at("dark").asBool());
          host = std::make_unique<Host>(std::move(rt), (dir + "/init.js").c_str(), (dir + "/app.bundle.js").c_str(), app,
              msg.at("width").asDouble(), msg.at("height").asDouble(), msg.at("scale").asDouble(), storage, "active",
              std::nullopt, notify, notify, install);
        } else {
          if (msg.at("type") == "size") host->scene.changes.reset();
          input(*host, msg);
        }
        if (auto tag = std::exchange(host->scene.focusRequest, {})) focus(*host, *tag);
      }
    }
    if (!host) continue;
    if (Clock::now() >= deadline || (host->moving() && Clock::now() >= frame)) {
      host->tick();
      host->scene.advanceAnimations();
      frame = Clock::now() + 16ms;
    }
    auto &scene = host->scene;
    if (auto tag = std::exchange(scene.focusRequest, {})) focus(*host, *tag);
    if (keyboard != bool(scene.activeInput)) {
      keyboard = scene.activeInput != 0;
      send(folly::toJson(dynamic::object("type", "keyboard")("active", keyboard)));
    }
    for (auto &[id, request] : scene.imageRequests) {
      dynamic message = dynamic::object("type", "image")("id", int64_t(id))("uri", request.uri);
      if (!request.method.empty()) message["method"] = request.method;
      if (!request.body.empty()) message["body"] = request.body;
      if (!request.headers.empty()) {
        dynamic headers = dynamic::object();
        for (const auto &[name, value] : request.headers) headers[name] = value;
        message["headers"] = std::move(headers);
      }
      send(folly::toJson(message));
    }
    scene.imageRequests.clear();
    if (std::exchange(scene.dirty, false)) {
      send(clayCommit(scene, wireBytes));
      if (scene.changes) scene.changes->clear();
      else if (patches) scene.changes.emplace();
    }
  }
  if (host) host->stop();
  host.reset();
  close(wake);
  close(output);
}
}

int main(int argc, char **argv) {
  try {
    if (argc != 4) throw std::runtime_error("Expected APP BUNDLE_DIR STORAGE_FILE");
    run(argv[1], argv[2], argv[3]);
    return 0;
  } catch (const std::exception &e) {
    std::cerr << "unikit-hermes: " << e.what() << std::endl;
    return 1;
  }
}
