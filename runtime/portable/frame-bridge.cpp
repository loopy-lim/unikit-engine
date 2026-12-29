#include "frame-bridge.h"
#include <stdexcept>
#include <utility>

struct FrameBridge::Window final : WindowHost {
  FrameBridge &bridge;
  explicit Window(FrameBridge &bridge) : bridge(bridge) {}

  void send(Input event, bool edit = false) {
    std::lock_guard lock(bridge.mutex);
    if (bridge.closed) return;
    if (auto next = event.target<Scroll>(); next && !next->event.phase && !bridge.events.empty()) {
      auto last = bridge.events.back().target<Scroll>();
      if (last && !last->event.phase && last->event.tag == next->event.tag && last->event.generation == next->event.generation) {
        *last = *next;
        return;
      }
    }
    if (bridge.events.size() >= 4096) throw std::runtime_error("Fabric input queue full");
    bridge.events.push_back(std::move(event));
    if (edit) ++bridge.editSequence;
    if (bridge.wakeWorker && bridge.events.size() == 1) bridge.wakeWorker();
  }
  void appState(const char *state) override {
    send([state = std::string(state)](Host &host) { host.appState(state.c_str()); });
  }
  void appearance(bool dark) override {
    send([dark](Host &host) { host.appearance(dark); });
  }
  void openURL(const std::string &url) override {
    send([url](Host &host) { host.openURL(url); });
  }
  void resize(float w, float h, float scale) override {
    send([=](Host &host) { host.resize(w, h, scale); });
  }
  void acceptPointer(float x, float y, bool down, std::optional<fb_input> hit) override {
    send([=](Host &host) { host.acceptPointer(x, y, down, hit); });
  }
  struct Scroll {
    fb_scroll event;
    uint64_t sequence;
    void operator()(Host &host) const { host.acceptScroll(event, sequence); }
  };
  void dispatchScroll(const fb_scroll &event) override {
    send(Scroll{event, ++scene.nodes.at(event.tag).scrollSequence});
  }
  void edit(int tag, uint32_t phase, std::string text, int start, int end) override {
    auto &node = scene.nodes.at(tag);
    auto generation = node.props.generation;
    if (phase == 1) scene.activeInput = tag;
    if (phase == 2) {
      node.text = text;
      ++node.edits;
    }
    if (phase == 4) scene.activeInput = 0;
    send([=, text = std::move(text)](Host &host) mutable {
      auto it = host.scene.nodes.find(tag);
      if (it != host.scene.nodes.end() && it->second.props.generation == generation)
        host.edit(tag, phase, std::move(text), start, end);
    }, true);
  }
  void update() override {
    std::unique_ptr<Delta> frame;
    {
      std::lock_guard lock(bridge.mutex);
      if (!bridge.error.empty()) throw std::runtime_error(bridge.error);
      if (!bridge.wakeWorker || std::exchange(bridge.wantsFrame, false)) {
        bridge.requested = true;
        if (bridge.wakeWorker) bridge.wakeWorker();
      }
      if (bridge.pending && bridge.pending->editSequence == bridge.editSequence) frame = std::move(bridge.pending);
    }
    if (!frame) return scene.advanceAnimations();
    std::vector<int> mounted;
    mounted.reserve(frame->nodes.size());
    for (auto &[tag, patch] : frame->nodes) {
      if (!patch) {
        scene.nodes.erase(tag);
        continue;
      }
      auto &node = scene.nodes[tag];
      if (node.props.generation == patch->props.generation && node.scrollSequence > patch->scrollSequence) {
        patch->offset = node.offset;
        patch->scrollSequence = node.scrollSequence;
      }
      node = std::move(*patch);
      scene.changed(tag);
      mounted.push_back(tag);
    }
    scene.activeInput = frame->activeInput;
    scene.focusRequest = frame->focus;
    scene.animations = std::move(frame->animations);
    scene.dirty = true;
    scene.advanceAnimations(mounted);
  }
  bool suspend(std::function<void()> wake) override {
    std::lock_guard lock(bridge.mutex);
    if (!bridge.wakeWorker || bridge.requested || bridge.wantsFrame || bridge.pending || !bridge.error.empty()) return false;
    bridge.wakeWindow = std::move(wake);
    return true;
  }
  void stop() override { bridge.close(); }
};

std::unique_ptr<WindowHost> FrameBridge::window() { return std::make_unique<Window>(*this); }

void FrameBridge::listen(std::function<void()> wake) {
  std::lock_guard lock(mutex);
  wakeWorker = std::move(wake);
  if (wakeWorker) wakeWorker();
}

void FrameBridge::requestWork() {
  std::lock_guard lock(mutex);
  if (!closed && wakeWorker) wakeWorker();
}

void FrameBridge::notifyWindow() {
  if (auto wake = std::exchange(wakeWindow, {})) wake();
}

void FrameBridge::requestFrame() {
  std::lock_guard lock(mutex);
  if (closed) return;
  wantsFrame = true;
  notifyWindow();
}

bool FrameBridge::pump(Host &host, bool *didTick) {
  std::deque<Input> batch;
  uint64_t sequence;
  bool tick, stop;
  {
    std::lock_guard lock(mutex);
    stop = closed;
    tick = std::exchange(requested, false);
    sequence = editSequence;
    batch.swap(events);
  }
  for (auto &event : batch) event(host);
  if (stop) return false;
  if (didTick) *didTick = tick;
  host.drainPendingTasks();
  if (tick) host.tick();
  auto &scene = host.scene;
  if (!scene.changes) {
    scene.changes.emplace();
    for (const auto &[tag, node] : scene.nodes) scene.changes->insert(tag);
  }
  if (!scene.dirty && scene.changes->empty() && !scene.focusRequest && batch.empty()) return true;
  std::unique_ptr<Delta> frame;
  {
    std::lock_guard lock(mutex);
    frame = std::move(pending);
  }
  if (!frame) frame = std::make_unique<Delta>();
  frame->animations = scene.animations;
  frame->activeInput = scene.activeInput;
  frame->editSequence = sequence;
  if (scene.focusRequest) frame->focus = scene.focusRequest;
  if (frame->focus && *frame->focus) {
    auto it = scene.nodes.find(*frame->focus);
    if (it == scene.nodes.end()) frame->focus.reset();
    else if (scene.focusRequest) frame->focusGeneration = it->second.props.generation;
    else if (it->second.props.generation != frame->focusGeneration) frame->focus.reset();
  }
  for (int tag : *scene.changes) {
    auto &patch = frame->nodes[tag];
    auto it = scene.nodes.find(tag);
    if (it == scene.nodes.end()) {
      patch.reset();
      continue;
    }
    auto &node = it->second;
    int start = node.start, end = node.end;
    if (patch && patch->props.generation == node.props.generation && start < 0 && patch->edits == node.edits) {
      start = patch->start;
      end = patch->end;
    }
    patch = node;
    patch->start = start;
    patch->end = end;
    patch->remote.reset();
    node.start = node.end = -1;
  }
  scene.changes->clear();
  scene.dirty = false;
  scene.focusRequest.reset();
  std::lock_guard lock(mutex);
  if (closed) return false;
  pending.swap(frame);
  notifyWindow();
  return true;
}

void FrameBridge::fail(std::string message) {
  std::lock_guard lock(mutex);
  error = std::move(message);
  notifyWindow();
}

void FrameBridge::close() {
  std::lock_guard lock(mutex);
  if (closed) return;
  closed = true;
  wakeWindow = {};
  pending.reset();
  if (wakeWorker) wakeWorker();
}
