#pragma once

#define UNIKIT_FRAME_SOURCE
#include "UniKitFrames.h"
#undef UNIKIT_FRAME_SOURCE
#include <atomic>
#ifdef _WIN32
#include <chrono>
#include <memory>
#include <winrt/Microsoft.UI.Dispatching.h>
#else
#import <AppKit/AppKit.h>
#endif

namespace unikit {
extern "C" uint64_t unikit_desktop_begin(const void *owner, int32_t surface);
#ifndef _WIN32
extern "C" uint64_t unikit_desktop_begin_headless(const void *owner, int32_t surface);
#endif
extern "C" bool unikit_desktop_tick(uint64_t ticket, UniKitFrameHandler receive);
extern "C" void unikit_desktop_end(uint64_t ticket);

static std::atomic<UniKitFrameHandler> handler{nullptr};

static void present(int32_t surface, const uint32_t *pixels, size_t width, size_t height) {
  if (auto receive = handler.load()) receive(surface, pixels, width, height);
}

static void scheduleFrames(const void *owner, int32_t surface) {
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
    auto timer = queue.CreateTimer();
    timer.Interval(std::chrono::milliseconds(16));
    timer.IsRepeating(true);
    auto keepAlive = std::make_shared<DispatcherQueueTimer>(nullptr);
    timer.Tick([ticket, keepAlive](auto const &sender, auto const &) {
      if (!unikit_desktop_tick(ticket, present)) {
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
  NSNotificationCenter *center = [NSNotificationCenter defaultCenter];
  id observer = [center addObserverForName:NSApplicationWillTerminateNotification object:nil queue:nil
                              usingBlock:^(NSNotification *) { unikit_desktop_end(ticket); }];
  NSTimer *timer = [NSTimer timerWithTimeInterval:1.0 / 60.0 repeats:YES block:^(NSTimer *source) {
    if (!unikit_desktop_tick(ticket, present)) {
      [source invalidate];
      [center removeObserver:observer];
    }
  }];
  [[NSRunLoop mainRunLoop] addTimer:timer forMode:NSRunLoopCommonModes];
#endif
}
}

extern "C" void UniKitDesktopSetFrameHandler(UniKitFrameHandler handler) {
  unikit::handler.store(handler);
}
