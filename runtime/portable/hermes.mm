#include "mac.h"
#include "frame-bridge.h"
#include "hermes-update.h"
#include <hermes/hermes.h>
#include <include/core/SkCanvas.h>
#include <include/core/SkSurface.h>
#include <algorithm>
#include <cmath>
#include <condition_variable>
#include <thread>
#include <pthread/qos.h>
#ifdef UNIKIT_RUSTRA
#include "UnikitJSIBridge.hpp"
#endif

std::function<void()> installNetwork(facebook::jsi::Runtime &, std::shared_ptr<facebook::react::CallInvoker>, const std::string &);

@implementation HermesView
- (size_t)glyphCacheBytes { return 256u << 10; }
- (void)start {
  [super start];
  metal.contentsGravity = kCAGravityCenter;
  metal.backgroundColor = NSColor.whiteColor.CGColor;
}
- (void)releaseIdleResources {
  [super releaseIdleResources];
  metal.drawableSize = CGSizeMake(1, 1);
}
- (SkIRect)drawableBoundsForSize:(SkISize)size {
  return Compositor::directViewport(host->scene, size, metal.contentsScale);
}
- (void)paint:(SkSurface *)surface drawable:(id<CAMetalDrawable>)drawable {
  auto canvas = surface->getCanvas();
  SkAutoCanvasRestore restore(canvas, true);
  canvas->translate(-drawableBounds.left(), -drawableBounds.top());
  canvas->scale(metal.contentsScale, metal.contentsScale);
  host->scene.paint(*canvas);
}
@end

namespace {
namespace jsi = facebook::jsi;
using Clock = std::chrono::steady_clock;
FrameBridge bridge;

struct Worker {
  std::mutex mutex;
  std::condition_variable ready;
  bool signalled = false;
  bool animation = false;
  Clock::time_point deadline = Clock::time_point::max();
  std::jthread thread;
  bool failed = false;
  HermesUpdate update;

  void wake() {
    std::lock_guard lock(mutex);
    signalled = true;
    ready.notify_one();
  }

  void wait() {
    std::unique_lock lock(mutex);
    if (deadline == Clock::time_point::max()) ready.wait(lock, [&] { return signalled; });
    else ready.wait_until(lock, deadline, [&] { return signalled; });
    signalled = false;
    lock.unlock();
    if (Clock::now() >= deadline) {
      deadline = Clock::time_point::max();
      bridge.requestFrame();
    }
  }

  void run(const char *const *args, float scale, std::string storage, const char *state) {
    auto config = hermes::vm::RuntimeConfig::Builder()
        .withGCConfig(hermes::vm::GCConfig::Builder().withInitHeapSize(2 << 20)
            .withShouldReleaseUnused(hermes::vm::kReleaseUnusedYoungAlways).build())
        .withMicrotaskQueue(true).build();
    auto rt = facebook::hermes::makeHermesRuntime(config);
    rt->global().setProperty(*rt, "__unikitScheduleFrame", jsi::Function::createFromHostFunction(*rt,
        jsi::PropNameID::forAscii(*rt, "__unikitScheduleFrame"), 2,
        [this](auto &, const auto &, const auto *argv, size_t count) {
          double ms = count && argv[0].isNumber() ? argv[0].getNumber() : INFINITY;
          bool next = count > 1 && argv[1].isBool() && argv[1].getBool();
          if (next != animation && pthread_set_qos_class_self_np(next ? QOS_CLASS_USER_INITIATED : QOS_CLASS_DEFAULT, 0) == 0)
            animation = next;
          deadline = Clock::time_point::max();
          if (ms <= 0) bridge.requestFrame();
          else if (std::isfinite(ms)) deadline = Clock::now() + std::chrono::milliseconds(int64_t(std::ceil(std::min(ms, 2147483647.0))));
          return jsi::Value::undefined();
        }));
    Host::Install install = [](jsi::Runtime &runtime, std::shared_ptr<facebook::react::CallInvoker> invoker,
                               const std::string &assets) -> std::function<void()> {
      auto shutdown = installNetwork(runtime, invoker, assets);
#ifdef UNIKIT_RUSTRA
      unikit_bridge::installUnikitJSIWithInvoker(runtime, std::move(invoker));
      return [shutdown] {
        shutdown();
        unikit_bridge::invalidateUnikitJSI();
      };
#else
      return shutdown;
#endif
    };
    auto patch = update.select(storage);
    auto size = unikitMacWindowSize();
    Host host(std::move(rt), args[1], args[2], args[3], float(size.width), float(size.height), scale,
              std::move(storage), state, std::move(patch),
              [] { bridge.requestFrame(); }, [] { bridge.requestWork(); }, install);
    bridge.listen([this] { wake(); });
    try {
      for (;;) {
        wait();
        @autoreleasepool {
          if (!bridge.pump(host)) break;
        }
      }
      host.stop();
    } catch (const std::exception &e) {
      throw std::runtime_error(e.what());
    }
  }
};
Worker worker;

std::unique_ptr<WindowHost> create(const char *const *args, float scale, std::string storage, const char *state) {
  worker.thread = std::jthread([=, storage = std::move(storage)]() mutable {
    @autoreleasepool {
      try { worker.run(args, scale, std::move(storage), state); }
      catch (const std::exception &e) {
        worker.failed = true;
        bridge.fail(e.what());
      }
      bridge.listen({});
    }
  });
  return bridge.window();
}
}

int main(int argc, char **argv) {
  @autoreleasepool {
    NSBundle *bundle = NSBundle.mainBundle;
    NSString *app = [bundle objectForInfoDictionaryKey:@"UniKitApp"];
    NSString *init = [bundle pathForResource:@"init" ofType:@"hbc"];
    NSString *entry = [bundle pathForResource:@"app.bundle" ofType:@"hbc"];
    const char *args[] = {argv[0], init.fileSystemRepresentation, entry.fileSystemRepresentation, app.UTF8String};
    if (app && (!init || !entry || !app.length)) return 1;
    Class view = HermesView.class;
#ifdef UNIKIT_APP_CHECK
    if (argc == 4) view = NSClassFromString(std::string_view(argv[3]) == "Motion" ? @"MotionCheck" : @"AppCheck");
#endif
    int result = runMacApp(app ? 4 : argc, app ? args : argv, view, create);
    bridge.close();
    if (worker.thread.joinable()) worker.thread.join();
    if (worker.failed || result) return 1;
    try { worker.update.confirm(); }
    catch (const std::exception &e) {
      fprintf(stderr, "rn-host: %s\n", e.what());
      return 1;
    }
    return 0;
  }
}
