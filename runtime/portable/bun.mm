#include "bun-jsi.h"
#include "frame-bridge.h"
#include "mac.h"
#include <array>
#include <stdexcept>

#ifdef UNIKIT_APP_CHECK
void installFrameProbe(napi_env env);
#endif

namespace {
FrameBridge bridge;
thread_local std::unique_ptr<Host> worker;
thread_local napi_threadsafe_function signalWorker = nullptr;

std::string argument(napi_env env, napi_value arg, size_t limit = 16384) {
  size_t n = 0;
  if (napi_get_value_string_utf8(env, arg, nullptr, 0, &n) != napi_ok || n > limit)
    throw std::runtime_error("Invalid UniKit argument");
  std::string result(n, 0);
  if (napi_get_value_string_utf8(env, arg, result.data(), n + 1, &n) != napi_ok || result.find('\0') != std::string::npos)
    throw std::runtime_error("Invalid UniKit string");
  return result;
}

template<size_t N> auto args(napi_env env, napi_callback_info info) {
  size_t count = N;
  std::array<napi_value, N> argv;
  if (napi_get_cb_info(env, info, &count, argv.data(), nullptr, nullptr) != napi_ok || count != N)
    throw std::runtime_error("Missing UniKit arguments");
  std::array<std::string, N> result;
  for (size_t i = 0; i < N; ++i) result[i] = argument(env, argv[i], i == 4 ? 32u << 20 : 16384);
  return result;
}

napi_value openWindow(napi_env env, napi_callback_info info) {
  if (![NSThread isMainThread]) throw std::runtime_error("Window requires the main thread");
  auto [name] = args<1>(env, info);
  const char *argv[] = {"bun", "", "", name.c_str()};
  Class view = DesktopView.class;
#ifdef UNIKIT_APP_CHECK
  if (name == "Remote" || name == "HTTPS") view = NSClassFromString(@"RemoteCheck");
  else view = NSClassFromString(name == "AnimationCheck" ? @"AnimationCheck" : name == "Motion" ? @"MotionCheck" : @"AppCheck");
#endif
  int code = runMacApp(4, argv, view, [](const char *const *, float, std::string, const char *) { return bridge.window(); });
  bridge.close();
  napi_value result;
  napi_create_int32(env, code, &result);
  return result;
}

napi_value start(napi_env env, napi_callback_info info) {
  if ([NSThread isMainThread] || worker) throw std::runtime_error("Start a dedicated Bun worker");
  auto [init, bundle, name, storage, update] = args<5>(env, info);
#ifdef UNIKIT_APP_CHECK
  if (name == "AnimationCheck") installFrameProbe(env);
#endif
  std::optional<std::string> source;
  if (!update.empty()) source = std::move(update);
  auto size = unikitMacWindowSize();
  worker = std::make_unique<Host>(bunRuntime(env), init.c_str(), bundle.c_str(), name.c_str(),
                                  float(size.width), float(size.height), 1, storage, "inactive", std::move(source),
                                  [] { bridge.requestFrame(); }, [] { bridge.requestWork(); });
  return nullptr;
}

napi_value listen(napi_env env, napi_callback_info info) {
  napi_value callback, label;
  size_t count = 1;
  if (!worker || signalWorker || napi_get_cb_info(env, info, &count, &callback, nullptr, nullptr) != napi_ok ||
      count != 1 || napi_create_string_utf8(env, "UniKit frame", NAPI_AUTO_LENGTH, &label) != napi_ok ||
      napi_create_threadsafe_function(env, callback, nullptr, label, 1, 1, nullptr, nullptr, nullptr, nullptr,
                                      &signalWorker) != napi_ok)
    throw std::runtime_error("Cannot register Bun worker wakeup");
  bridge.listen([signal = signalWorker] { napi_call_threadsafe_function(signal, nullptr, napi_tsfn_nonblocking); });
  return nullptr;
}

napi_value requestFrame(napi_env, napi_callback_info) {
  bridge.requestFrame();
  return nullptr;
}

napi_value pump(napi_env env, napi_callback_info) {
  if (!worker) throw std::runtime_error("Missing Bun worker");
  bool tick = false;
  bool running = bridge.pump(*worker, &tick);
  if (!running) worker->stop();
  napi_value result;
  if (running && !tick) napi_get_undefined(env, &result);
  else napi_get_boolean(env, running, &result);
  return result;
}

napi_value dispose(napi_env, napi_callback_info) {
  bridge.listen({});
  if (signalWorker) napi_release_threadsafe_function(signalWorker, napi_tsfn_release);
  signalWorker = nullptr;
  worker.reset();
  return nullptr;
}

napi_value fail(napi_env env, napi_callback_info info) {
  auto [message] = args<1>(env, info);
  bridge.fail(std::move(message));
  return nullptr;
}

template<napi_callback fn> napi_value guarded(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    try { return fn(env, info); }
    catch (const std::exception &e) { napi_throw_error(env, nullptr, e.what()); }
    return nullptr;
  }
}
}

NAPI_MODULE_INIT() {
  auto bind = [&](const char *name, napi_callback fn) {
    napi_value f;
    napi_create_function(env, name, NAPI_AUTO_LENGTH, fn, nullptr, &f);
    napi_set_named_property(env, exports, name, f);
  };
  bind("open", guarded<openWindow>);
  bind("start", guarded<start>);
  bind("listen", guarded<listen>);
  bind("requestFrame", guarded<requestFrame>);
  bind("pump", guarded<pump>);
  bind("fail", guarded<fail>);
  bind("dispose", guarded<dispose>);
  return exports;
}
