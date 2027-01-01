#import "swift-bridge.h"
#import <Foundation/Foundation.h>
#include <ReactCommon/CallInvoker.h>
#include <dispatch/dispatch.h>
#include <dlfcn.h>
#include <atomic>
#include <cstdlib>
#include <memory>
#include <stdexcept>
#include <string>
#include <sys/stat.h>
#include <unordered_set>
#include <vector>

namespace {
namespace jsi = facebook::jsi;

using ManifestFn = char *(*)();
using InvokeFn = char *(*)(const char *, const char *);
using FreeFn = void (*)(char *);

struct LoadedSwiftModule {
  void *handle = nullptr;
  InvokeFn invoke = nullptr;
  FreeFn release = nullptr;
  std::string name;
  std::vector<std::string> methods;
  std::unordered_set<std::string> asyncMethods;
  ~LoadedSwiftModule() {
    if (handle) dlclose(handle);
  }
};

bool validDylibPath(const std::string &path) {
  if (path.empty() || path[0] != '/' || path.size() > 4096 || path.find('\0') != std::string::npos) return false;
  struct stat st {};
  return lstat(path.c_str(), &st) == 0 && S_ISREG(st.st_mode);
}

std::vector<std::string> splitPaths(const char *raw) {
  std::vector<std::string> result;
  if (!raw || !*raw) return result;
  std::string_view view(raw);
  size_t start = 0;
  while (start <= view.size() && result.size() < 32) {
    size_t end = view.find(':', start);
    if (end == std::string_view::npos) end = view.size();
    std::string item(view.substr(start, end - start));
    if (!item.empty()) result.push_back(std::move(item));
    if (end == view.size()) break;
    start = end + 1;
  }
  return result;
}

jsi::Value parseJSON(jsi::Runtime &rt, const std::string &jsonText) {
  auto json = rt.global().getPropertyAsObject(rt, "JSON");
  auto parse = json.getPropertyAsFunction(rt, "parse");
  return parse.call(rt, jsi::String::createFromUtf8(rt, jsonText));
}

std::string stringifyJSON(jsi::Runtime &rt, const jsi::Value &value) {
  if (value.isUndefined() || value.isNull()) return "{}";
  auto json = rt.global().getPropertyAsObject(rt, "JSON");
  auto stringify = json.getPropertyAsFunction(rt, "stringify");
  auto result = stringify.call(rt, value);
  return result.isString() ? result.asString(rt).utf8(rt) : "{}";
}

std::shared_ptr<LoadedSwiftModule> loadSwiftModule(const std::string &path) {
  if (!validDylibPath(path)) throw std::runtime_error("Invalid Swift module path: " + path);
  auto mod = std::make_shared<LoadedSwiftModule>();
  mod->handle = dlopen(path.c_str(), RTLD_NOW | RTLD_LOCAL);
  if (!mod->handle) {
    const char *err = dlerror();
    throw std::runtime_error(std::string("Failed to load Swift module: ") + (err ? err : path));
  }
  auto manifest = reinterpret_cast<ManifestFn>(dlsym(mod->handle, "unikit_swift_manifest"));
  mod->invoke = reinterpret_cast<InvokeFn>(dlsym(mod->handle, "unikit_swift_invoke"));
  mod->release = reinterpret_cast<FreeFn>(dlsym(mod->handle, "unikit_swift_free"));
  if (!manifest || !mod->invoke || !mod->release) {
    throw std::runtime_error("Swift module missing required unikit_swift_* symbols: " + path);
  }
  char *rawManifest = manifest();
  if (!rawManifest) throw std::runtime_error("Empty Swift module manifest: " + path);
  std::string manifestText(rawManifest);
  mod->release(rawManifest);
  NSData *data = [NSData dataWithBytes:manifestText.data() length:manifestText.size()];
  id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  if (![parsed isKindOfClass:NSDictionary.class]) {
    throw std::runtime_error("Invalid Swift module manifest JSON: " + path);
  }
  NSDictionary *dict = parsed;
  NSString *name = dict[@"name"];
  NSArray *methods = dict[@"methods"];
  if (![name isKindOfClass:NSString.class] || !name.length || ![methods isKindOfClass:NSArray.class]) {
    throw std::runtime_error("Malformed Swift module manifest fields: " + path);
  }
  mod->name = name.UTF8String;
  for (id item in methods) {
    if ([item isKindOfClass:NSString.class] && ((NSString *)item).length) {
      mod->methods.emplace_back(((NSString *)item).UTF8String);
    }
  }
  NSArray *asyncMethods = dict[@"asyncMethods"];
  if ([asyncMethods isKindOfClass:NSArray.class]) {
    for (id item in asyncMethods) {
      if ([item isKindOfClass:NSString.class] && ((NSString *)item).length) {
        mod->asyncMethods.emplace(((NSString *)item).UTF8String);
      }
    }
  }
  return mod;
}

std::vector<std::string> bundledSwiftPaths() {
  std::vector<std::string> result;
  NSBundle *bundle = NSBundle.mainBundle;
  if (![bundle objectForInfoDictionaryKey:@"UniKitApp"]) return result;
  NSString *dir = [bundle.privateFrameworksPath stringByAppendingPathComponent:@"SwiftModules"];
  NSArray<NSString *> *items = [NSFileManager.defaultManager contentsOfDirectoryAtPath:dir error:nil];
  if (!items) return result;
  NSArray<NSString *> *sorted = [items sortedArrayUsingSelector:@selector(compare:)];
  for (NSString *name in sorted) {
    if (result.size() >= 32) break;
    if (![name hasSuffix:@".dylib"]) continue;
    result.emplace_back([dir stringByAppendingPathComponent:name].UTF8String);
  }
  return result;
}
}

std::function<void()> installMacSwiftModules(jsi::Runtime &rt,
                                             std::shared_ptr<facebook::react::CallInvoker> invoker) {
  auto paths = splitPaths(std::getenv("UNIKIT_SWIFT_MODULES"));
  if (paths.empty()) paths = bundledSwiftPaths();
  if (paths.empty()) return {};
  auto alive = std::make_shared<std::atomic<bool>>(true);
  auto loaded = std::make_shared<std::vector<std::shared_ptr<LoadedSwiftModule>>>();
  auto modules = rt.global().getPropertyAsObject(rt, "nativeModuleProxy");
  for (const auto &path : paths) {
    auto mod = loadSwiftModule(path);
    if (modules.hasProperty(rt, mod->name.c_str())) {
      throw std::runtime_error("Duplicate native module: " + mod->name);
    }
    jsi::Object proxy(rt);
    for (const auto &methodName : mod->methods) {
      const bool isAsync = invoker && mod->asyncMethods.contains(methodName);
      auto fn = jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forUtf8(rt, methodName), 1,
          [mod, methodName, isAsync, invoker, alive](
              jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
            std::string argsJson = count > 0 ? stringifyJSON(runtime, args[0]) : "{}";
            if (isAsync) {
              auto promiseCtor = runtime.global().getPropertyAsFunction(runtime, "Promise");
              auto executor = jsi::Function::createFromHostFunction(
                  runtime, jsi::PropNameID::forAscii(runtime, "executor"), 2,
                  [mod, methodName, argsJson = std::move(argsJson), invoker, alive](
                      jsi::Runtime &execRt, const jsi::Value &, const jsi::Value *pArgs, size_t pCount) -> jsi::Value {
                    if (pCount < 2) return jsi::Value::undefined();
                    auto resolveFn = std::make_shared<jsi::Function>(pArgs[0].asObject(execRt).asFunction(execRt));
                    auto rejectFn = std::make_shared<jsi::Function>(pArgs[1].asObject(execRt).asFunction(execRt));
                    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
                      char *raw = mod->invoke(methodName.c_str(), argsJson.c_str());
                      std::string responseText;
                      if (raw) {
                        responseText.assign(raw);
                        mod->release(raw);
                      }
                      if (!alive->load()) return;
                      invoker->invokeAsync([resolveFn, rejectFn, responseText = std::move(responseText), alive](
                                               jsi::Runtime &jsRt) {
                        if (!alive->load()) return;
                        if (responseText.empty()) {
                          rejectFn->call(jsRt, jsi::String::createFromAscii(jsRt, "Swift module returned null response"));
                          return;
                        }
                        auto envelope = parseJSON(jsRt, responseText).asObject(jsRt);
                        if (!envelope.getProperty(jsRt, "ok").getBool()) {
                          auto errVal = envelope.getProperty(jsRt, "error");
                          std::string msg = errVal.isString() ? errVal.asString(jsRt).utf8(jsRt) : "Swift module error";
                          auto errorCtor = jsRt.global().getPropertyAsFunction(jsRt, "Error");
                          rejectFn->call(jsRt, errorCtor.callAsConstructor(jsRt, jsi::String::createFromUtf8(jsRt, msg)));
                          return;
                        }
                        resolveFn->call(jsRt, envelope.getProperty(jsRt, "value"));
                      });
                    });
                    return jsi::Value::undefined();
                  });
              return promiseCtor.callAsConstructor(runtime, std::move(executor));
            }
            char *raw = mod->invoke(methodName.c_str(), argsJson.c_str());
            if (!raw) throw jsi::JSError(runtime, "Swift module returned null response");
            std::string responseText(raw);
            mod->release(raw);
            auto envelope = parseJSON(runtime, responseText).asObject(runtime);
            if (!envelope.getProperty(runtime, "ok").getBool()) {
              auto errVal = envelope.getProperty(runtime, "error");
              std::string msg = errVal.isString() ? errVal.asString(runtime).utf8(runtime) : "Swift module error";
              throw jsi::JSError(runtime, msg);
            }
            return envelope.getProperty(runtime, "value");
          });
      proxy.setProperty(rt, methodName.c_str(), std::move(fn));
    }
    modules.setProperty(rt, mod->name.c_str(), std::move(proxy));
    loaded->push_back(std::move(mod));
  }
  return [alive, loaded] {
    alive->store(false);
    loaded->clear();
  };
}
