#pragma once
#include <JavaScriptCore/JavaScript.h>
#include <mutex>
#include <thread>
#include <vector>

struct us_loop_t;
extern "C" void us_wakeup_loop(us_loop_t *loop);

namespace facebook::jsc {
class DesktopJSCReleases {
  const std::thread::id owner = std::this_thread::get_id();
  const JSContextRef context;
  std::mutex mutex;
  std::vector<JSValueRef> pending;
  us_loop_t *loop = nullptr;
  bool closed = false;

public:
  explicit DesktopJSCReleases(JSContextRef ctx) : context(ctx) {}
  void attach(us_loop_t *eventLoop) {
    std::lock_guard lock(mutex);
    loop = eventLoop;
  }
  void unprotect(JSValueRef value) {
    if (std::this_thread::get_id() == owner) {
      if (!closed)
        JSValueUnprotect(context, value);
      return;
    }
    std::lock_guard lock(mutex);
    if (closed)
      return;
    pending.push_back(value);
    if (loop && pending.size() == 1)
      us_wakeup_loop(loop);
  }
  void drain(bool close = false) {
    std::vector<JSValueRef> batch;
    {
      std::lock_guard lock(mutex);
      if (close) {
        closed = true;
        loop = nullptr;
      }
      batch.swap(pending);
    }
    for (auto value : batch)
      JSValueUnprotect(context, value);
  }
};
}
