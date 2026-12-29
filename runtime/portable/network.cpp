#include <ReactCommon/TurboModule.h>
#include <mutex>

using namespace facebook::react;
namespace jsi = facebook::jsi;
#include "desktop-websocket.h"

extern "C" void unikit_network_initialize();

namespace {
struct Session {
  std::shared_ptr<CallInvoker> queue;
  std::shared_ptr<DesktopNetwork> http;
  std::shared_ptr<DesktopWebSocket> sockets;
  bool posted = false;
};
std::mutex mutex;
std::weak_ptr<Session> current;
}

extern "C" int32_t fb_http_ready() {
  std::lock_guard lock(mutex);
  auto session = current.lock();
  if (!session) return 1;
  if (!session->posted) {
    session->posted = true;
    session->queue->invokeAsync([weak = current](jsi::Runtime &rt) {
      auto session = weak.lock();
      if (!session) return;
      {
        std::lock_guard lock(mutex);
        session->posted = false;
      }
      session->http->drain(rt, false);
      session->sockets->drain(rt, false);
    });
  }
  return 0;
}

std::function<void()> installNetwork(jsi::Runtime &rt, std::shared_ptr<CallInvoker> queue, const std::string &assets) {
  unikit_network_initialize();
  auto session = std::make_shared<Session>();
  auto active = [weak = std::weak_ptr(session)] { return !weak.expired(); };
  session->queue = queue;
  session->http = std::make_shared<DesktopNetwork>(rt, queue, active, assets);
  session->sockets = std::make_shared<DesktopWebSocket>(rt, queue, active);
  auto modules = rt.global().getPropertyAsObject(rt, "nativeModuleProxy");
  modules.setProperty(rt, "Networking", jsi::Object::createFromHostObject(rt, session->http));
  modules.setProperty(rt, "WebSocketModule", jsi::Object::createFromHostObject(rt, session->sockets));
#ifdef UNIKIT_HERMES_NETWORK
  installBlobs(rt);
#endif
  std::lock_guard lock(mutex);
  if (!current.expired()) throw std::runtime_error("Network session already installed");
  current = session;
  return [session] {
    {
      std::lock_guard lock(mutex);
      current.reset();
    }
    session->http->retire(false);
    session->sockets->retire(false);
  };
}
