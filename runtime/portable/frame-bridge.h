#pragma once
#include "host.h"
#include <deque>
#include <functional>
#include <mutex>

class FrameBridge {
  struct Window;
  struct Delta {
    std::unordered_map<int, std::optional<Scene::Node>> nodes;
    std::shared_ptr<AnimationClock> animations;
    int activeInput;
    std::optional<int> focus;
    uint64_t focusGeneration = 0;
    uint64_t editSequence;
  };
  using Input = std::function<void(Host &)>;
  std::mutex mutex;
  std::deque<Input> events;
  std::unique_ptr<Delta> pending;
  std::string error;
  uint64_t editSequence = 0;
  bool requested = true, wantsFrame = false, closed = false;
  std::function<void()> wakeWindow, wakeWorker;
  void notifyWindow();

 public:
  std::unique_ptr<WindowHost> window();
  bool pump(Host &host, bool *didTick = nullptr);
  void listen(std::function<void()> wake);
  void requestFrame();
  void requestWork();
  void fail(std::string message);
  void close();
};
