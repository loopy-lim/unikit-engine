#pragma once

#define UNIKIT_FRAME_SOURCE
#include "UniKitFrames.h"
#undef UNIKIT_FRAME_SOURCE
#include <atomic>
#include <memory>
#include <utility>
#ifdef _WIN32
#include <chrono>
#include <winrt/Microsoft.UI.Dispatching.h>
#else
#import <AppKit/AppKit.h>
#endif

#ifdef UNIKIT_PRESENT
#ifdef _WIN32
#include "UniKitCompositionLayer.h"
#else
#include "UniKitAppKitLayer.h"
#endif
#endif

namespace unikit {
struct NativeLayer;
extern "C" uint64_t unikit_desktop_begin(const void *owner, int32_t surface);
#ifndef _WIN32
extern "C" uint64_t unikit_desktop_begin_headless(const void *owner, int32_t surface);
#endif
extern "C" bool unikit_desktop_tick(uint64_t ticket, UniKitFrameHandler receive);
extern "C" bool unikit_desktop_tick_layer(uint64_t ticket, UniKitFrameHandler receive);
extern "C" void unikit_desktop_end(uint64_t ticket);

static std::atomic<UniKitFrameHandler> handler{nullptr};

static std::atomic<UniKitFrameHandler> layerHandler{nullptr};

static void discard(int32_t, const uint32_t *, size_t, size_t) {}

static bool tick(uint64_t ticket, const std::shared_ptr<NativeLayer> &target) {
#ifdef UNIKIT_PRESENT
  if (target) {
    static thread_local NativeLayer *current = nullptr;
    auto previous = std::exchange(current, target.get());
    bool attached = unikit_desktop_tick_layer(ticket, [](int32_t, const uint32_t *pixels, size_t w, size_t h) {
      current->present(pixels, w, h);
    });
    current = previous;
    if (!attached) target->detach();
    return attached;
  }
#else
  (void)target;
#endif
  if (auto layer = layerHandler.load()) return unikit_desktop_tick_layer(ticket, layer);
  auto receive = handler.load();
  return unikit_desktop_tick(ticket, receive ? receive : discard);
}

template <typename... Args>
static void scheduleFrames(const void *owner, int32_t surface, Args&&... args) {
  std::shared_ptr<NativeLayer> target;
#ifdef _WIN32
  const auto ticket = unikit_desktop_begin(owner, surface);
  if (!ticket) return;
  try {
    using namespace winrt::Microsoft::UI::Dispatching;
    auto queue = DispatcherQueue::GetForCurrentThread();
    if (!queue) {
      unikit_desktop_end(ticket);
      ::OutputDebugStringW(L"UniKit: missing UI dispatcher queue\n");
      return;
    }
    if constexpr (sizeof...(Args) != 0) target = std::make_shared<NativeLayer>(std::forward<Args>(args)...);
    auto timer = queue.CreateTimer();
    timer.Interval(std::chrono::milliseconds(16));
    timer.IsRepeating(true);
    auto keepAlive = std::make_shared<DispatcherQueueTimer>(nullptr);
    timer.Tick([ticket, keepAlive, target](auto const &sender, auto const &) {
      if (!tick(ticket, target)) {
        sender.Stop();
        *keepAlive = nullptr;
      }
    });
    timer.Start();
    *keepAlive = timer;
  } catch (const winrt::hresult_error &) {
    unikit_desktop_end(ticket);
    ::OutputDebugStringW(L"UniKit: cannot schedule Clay frames\n");
  }
#else
  auto begin = unikit_desktop_begin;
  if (@available(macOS 14.0, *)) {
    if (!NSScreen.screens.count) begin = unikit_desktop_begin_headless;
  }
  const auto ticket = begin(owner, surface);
  if (!ticket) return;
  if constexpr (sizeof...(Args) != 0) target = std::make_shared<NativeLayer>(std::forward<Args>(args)...);
  NSNotificationCenter *center = [NSNotificationCenter defaultCenter];
  id observer = [center addObserverForName:NSApplicationWillTerminateNotification object:nil queue:nil
                              usingBlock:^(NSNotification *) { unikit_desktop_end(ticket); }];
  NSTimer *timer = [NSTimer timerWithTimeInterval:1.0 / 60.0 repeats:YES block:^(NSTimer *source) {
    if (!tick(ticket, target)) {
      [source invalidate];
      [center removeObserver:observer];
    }
  }];
  [[NSRunLoop mainRunLoop] addTimer:timer forMode:NSRunLoopCommonModes];
#endif
}
}

extern "C" void UniKitDesktopSetFrameHandler(UniKitFrameHandler handler) {
  unikit::layerHandler.store(nullptr);
  unikit::handler.store(handler);
}

extern "C" void UniKitDesktopSetLayerHandler(UniKitFrameHandler handler) {
  unikit::handler.store(nullptr);
  unikit::layerHandler.store(handler);
}
