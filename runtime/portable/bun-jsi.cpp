#include "bun-jsi.h"
#include <algorithm>
#include <atomic>
#include <mutex>
#include <thread>
#include <stdexcept>
#include <vector>

namespace {
using namespace facebook::jsi;

class BunRuntime final : public Runtime {
  struct Life {
    BunRuntime *runtime;
    napi_env env;
    const std::thread::id owner = std::this_thread::get_id();
    std::mutex mutex;
    std::vector<napi_ref> pending;

    Life(BunRuntime *runtime, napi_env env) : runtime(runtime), env(env) {}
    void release(napi_ref ref) {
      if (std::this_thread::get_id() == owner) {
        if (runtime) napi_delete_reference(env, ref);
      } else {
        std::lock_guard lock(mutex);
        if (runtime) pending.push_back(ref);
      }
    }
    void drain(bool closing = false) {
      std::vector<napi_ref> refs;
      {
        std::lock_guard lock(mutex);
        if (closing) runtime = nullptr;
        refs.swap(pending);
      }
      for (auto ref : refs) napi_delete_reference(env, ref);
    }
  };
  struct Handle final : PointerValue {
    std::shared_ptr<Life> life;
    napi_ref ref = nullptr;
    std::atomic_size_t owners = 1;
    bool boxed;
    Handle(std::shared_ptr<Life> life, bool boxed) : life(std::move(life)), boxed(boxed) {}
    void invalidate() noexcept override {
      if (--owners) return;
      if (ref) life->release(ref);
      delete this;
    }
  };
  struct Entry {
    std::shared_ptr<Life> life;
    std::shared_ptr<HostObject> object;
    std::shared_ptr<NativeState> state;
    HostFunctionType fn;
  };
  napi_env env;
  std::shared_ptr<Life> life;
  napi_ref objects = nullptr;
  napi_ref enqueue = nullptr;
  void check(napi_status status) const {
    if (status == napi_ok) return;
    bool pending = false;
    napi_is_exception_pending(env, &pending);
    if (pending) {
      napi_value exception;
      if (napi_get_and_clear_last_exception(env, &exception) == napi_ok)
        throw JSError(*const_cast<BunRuntime *>(this), value(exception));
    }
    const napi_extended_error_info *info = nullptr;
    napi_get_last_error_info(env, &info);
    throw JSINativeException(info && info->error_message ? info->error_message : "Bun Node-API error " + std::to_string(status));
  }
  template<class T = napi_value, class F, class... Args> T out(F fn, Args... args) const {
    T result{};
    check(fn(env, args..., &result));
    return result;
  }
  napi_value text(const char *s, size_t n = NAPI_AUTO_LENGTH) const { return out(napi_create_string_utf8, s, n); }
  napi_value jsGlobal() const { return out(napi_get_global); }
  napi_value invoke(napi_value receiver, const char *key, std::initializer_list<napi_value> args) const {
    auto fn = out(napi_get_named_property, receiver, key);
    return out(napi_call_function, receiver, fn, args.size(), args.begin());
  }
  template<class T> T wrap(napi_value v, bool boxed = false) const {
    if (boxed) {
      auto box = out(napi_create_object);
      check(napi_set_named_property(env, box, "v", v));
      v = box;
    }
    auto ref = out<napi_ref>(napi_create_reference, v, 1);
    auto handle = new Handle(life, boxed);
    handle->ref = ref;
    return make<T>(handle);
  }
  napi_value handleValue(const PointerValue *pointer) const {
    auto &h = *static_cast<const Handle *>(pointer);
    if (h.life != life) throw JSINativeException("Value belongs to another Bun instance");
    auto v = out(napi_get_reference_value, h.ref);
    return h.boxed ? out(napi_get_named_property, v, "v") : v;
  }
  napi_value js(const Pointer &p) const { return handleValue(getPointerValue(p)); }
  napi_value js(const Value &v) const {
    if (v.isUndefined()) return out(napi_get_undefined);
    if (v.isNull()) return out(napi_get_null);
    if (v.isBool()) return out(napi_get_boolean, v.getBool());
    if (v.isNumber()) return out(napi_create_double, v.getNumber());
    return handleValue(getPointerValue(v));
  }
  Value value(napi_value v) const {
    switch (out<napi_valuetype>(napi_typeof, v)) {
      case napi_undefined: return Value::undefined();
      case napi_null: return Value::null();
      case napi_boolean: return out<bool>(napi_get_value_bool, v);
      case napi_number: return out<double>(napi_get_value_double, v);
      case napi_string: return wrap<String>(v, true);
      case napi_symbol: return wrap<Symbol>(v, true);
      case napi_bigint: return wrap<BigInt>(v, true);
      case napi_function:
      case napi_object: return wrap<Object>(v);
      default: throw JSINativeException("Unsupported native value");
    }
  }
  Entry *entry(napi_value key, bool create = false) const {
    auto map = out(napi_get_reference_value, objects);
    auto v = invoke(map, "get", {key});
    if (out<napi_valuetype>(napi_typeof, v) == napi_external)
      return static_cast<Entry *>(out<void *>(napi_get_value_external, v));
    if (!create) return nullptr;
    auto item = std::make_unique<Entry>(Entry{life});
    auto token = out(napi_create_external, item.get(), [](napi_env, void *p, void *) { delete static_cast<Entry *>(p); }, nullptr);
    auto result = item.release();
    invoke(map, "set", {key, token});
    return result;
  }
  static napi_value dispatch(napi_env env, napi_callback_info info) {
    try {
      size_t count = 0;
      void *data = nullptr;
      napi_value receiver;
      if (napi_get_cb_info(env, info, &count, nullptr, &receiver, &data) != napi_ok || !data)
        throw std::runtime_error("Invalid native invocation");
      Entry &entry = *static_cast<Entry *>(data);
      if (!entry.life->runtime) throw std::runtime_error("Detached runtime");
      auto &rt = *entry.life->runtime;
      std::vector<napi_value> argv(count);
      rt.check(napi_get_cb_info(env, info, &count, argv.data(), &receiver, nullptr));
      std::vector<Value> args;
      args.reserve(count);
      for (auto arg : argv) args.push_back(rt.value(arg));
      auto result = entry.fn(rt, rt.value(receiver), args.data(), count);
      return rt.js(result);
    } catch (const std::exception &e) {
      napi_throw_error(env, nullptr, e.what());
      return nullptr;
    }
  }
  napi_value function(const std::string &name, HostFunctionType fn) {
    auto data = std::make_unique<Entry>(Entry{life, {}, {}, std::move(fn)});
    auto f = out(napi_create_function, name.data(), name.size(), dispatch, data.get());
    check(napi_add_finalizer(env, f, data.get(), [](napi_env, void *p, void *) { delete static_cast<Entry *>(p); }, nullptr, nullptr));
    auto token = out(napi_create_external, data.release(), nullptr, nullptr);
    invoke(out(napi_get_reference_value, objects), "set", {f, token});
    return f;
  }
  PointerValue *retain(const PointerValue *pv) {
    auto ptr = static_cast<Handle *>(const_cast<PointerValue *>(pv));
    if (ptr) ++ptr->owners;
    return ptr;
  }
  PointerValue *cloneObject(const PointerValue *p) override { return retain(p); }
  PointerValue *cloneString(const PointerValue *p) override { return retain(p); }
  PointerValue *clonePropNameID(const PointerValue *p) override { return retain(p); }
  PointerValue *cloneSymbol(const PointerValue *p) override { return retain(p); }
  PointerValue *cloneBigInt(const PointerValue *p) override { return retain(p); }
  PropNameID createPropNameIDFromAscii(const char *s, size_t n) override { return wrap<PropNameID>(text(s, n), true); }
  PropNameID createPropNameIDFromUtf8(const uint8_t *s, size_t n) override {
    return createPropNameIDFromAscii(reinterpret_cast<const char *>(s), n);
  }
  PropNameID createPropNameIDFromString(const String &v) override { return make<PropNameID>(retain(getPointerValue(v))); }
  PropNameID createPropNameIDFromSymbol(const Symbol &v) override { return make<PropNameID>(retain(getPointerValue(v))); }
  std::string string(napi_value v) const {
    if (out<napi_valuetype>(napi_typeof, v) == napi_symbol) v = invoke(jsGlobal(), "String", {v});
    size_t n = out<size_t>(napi_get_value_string_utf8, v, nullptr, 0);
    std::string result(n, '\0');
    result.resize(out<size_t>(napi_get_value_string_utf8, v, result.data(), n + 1));
    return result;
  }
  std::string utf8(const PropNameID &v) override { return string(js(v)); }
  std::string utf8(const String &v) override { return string(js(v)); }
  bool compare(const PropNameID &a, const PropNameID &b) override { return out<bool>(napi_strict_equals, js(a), js(b)); }
  std::string symbolToString(const Symbol &s) override { return string(js(s)); }
  BigInt createBigIntFromInt64(int64_t n) override { return wrap<BigInt>(out(napi_create_bigint_int64, n), true); }
  BigInt createBigIntFromUint64(uint64_t n) override { return wrap<BigInt>(out(napi_create_bigint_uint64, n), true); }
  bool bigintIsInt64(const BigInt &v) override { int64_t n; return out<bool>(napi_get_value_bigint_int64, js(v), &n); }
  bool bigintIsUint64(const BigInt &v) override { uint64_t n; return out<bool>(napi_get_value_bigint_uint64, js(v), &n); }
  uint64_t truncate(const BigInt &v) override { uint64_t n; out<bool>(napi_get_value_bigint_uint64, js(v), &n); return n; }
  String bigintToString(const BigInt &v, int radix) override {
    return wrap<String>(invoke(out(napi_coerce_to_object, js(v)), "toString", {out(napi_create_int32, radix)}), true);
  }
  String createStringFromAscii(const char *s, size_t n) override { return wrap<String>(text(s, n), true); }
  String createStringFromUtf8(const uint8_t *s, size_t n) override { return createStringFromAscii(reinterpret_cast<const char *>(s), n); }
  String createStringFromUtf16(const char16_t *s, size_t n) override { return wrap<String>(out(napi_create_string_utf16, s, n), true); }
  std::u16string utf16(const String &v) override {
    auto str = js(v);
    size_t n = out<size_t>(napi_get_value_string_utf16, str, nullptr, 0);
    std::u16string result(n, 0);
    result.resize(out<size_t>(napi_get_value_string_utf16, str, result.data(), n + 1));
    return result;
  }
  Object createObject() override { return wrap<Object>(out(napi_create_object)); }
  Object createObject(std::shared_ptr<HostObject> object) override {
    auto handler = out(napi_create_object);
    auto trap = [&](const char *name, HostFunctionType fn) {
      check(napi_set_named_property(env, handler, name, function(name, std::move(fn))));
    };
    trap("get", [this, object](Runtime &rt, const Value &, const Value *args, size_t) {
      return object->get(rt, wrap<PropNameID>(js(args[1]), true));
    });
    trap("set", [this, object](Runtime &rt, const Value &, const Value *args, size_t) {
      object->set(rt, wrap<PropNameID>(js(args[1]), true), args[2]);
      return Value(true);
    });
    trap("ownKeys", [this, object](Runtime &rt, const Value &, const Value *, size_t) {
      auto names = object->getPropertyNames(rt);
      auto keys = createArray(names.size());
      for (size_t i = 0; i < names.size(); ++i) check(napi_set_element(env, js(keys), i, js(names[i])));
      return Value(std::move(keys));
    });
    trap("getOwnPropertyDescriptor", [](Runtime &rt, const Value &, const Value *, size_t) {
      Object d(rt);
      d.setProperty(rt, "configurable", true);
      d.setProperty(rt, "enumerable", true);
      return Value(std::move(d));
    });
    napi_value args[] = {out(napi_create_object), handler};
    auto proxy = out(napi_new_instance, out(napi_get_named_property, jsGlobal(), "Proxy"), 2, args);
    entry(proxy, true)->object = std::move(object);
    return wrap<Object>(proxy);
  }
  std::shared_ptr<HostObject> getHostObject(const Object &o) override { auto e = entry(js(o)); return e ? e->object : nullptr; }
  bool isHostObject(const Object &o) const override { auto e = entry(js(o)); return e && e->object; }
  HostFunctionType &getHostFunction(const Function &f) override {
    auto e = entry(js(f));
    if (!e || !e->fn) throw JSINativeException("Not a host function");
    return e->fn;
  }
  bool isHostFunction(const Function &f) const override { auto e = entry(js(f)); return e && e->fn; }
  bool hasNativeState(const Object &o) override { return bool(getNativeState(o)); }
  std::shared_ptr<NativeState> getNativeState(const Object &o) override { auto e = entry(js(o)); return e ? e->state : nullptr; }
  void setNativeState(const Object &o, std::shared_ptr<NativeState> s) override { entry(js(o), true)->state = std::move(s); }
  Value getProperty(const Object &o, const PropNameID &k) override { return value(out(napi_get_property, js(o), js(k))); }
  Value getProperty(const Object &o, const String &k) override { return value(out(napi_get_property, js(o), js(k))); }
  bool hasProperty(const Object &o, const PropNameID &k) override { return out<bool>(napi_has_property, js(o), js(k)); }
  bool hasProperty(const Object &o, const String &k) override { return out<bool>(napi_has_property, js(o), js(k)); }
  void setPropertyValue(const Object &o, const PropNameID &k, const Value &v) override { check(napi_set_property(env, js(o), js(k), js(v))); }
  void setPropertyValue(const Object &o, const String &k, const Value &v) override { check(napi_set_property(env, js(o), js(k), js(v))); }
  bool isArray(const Object &o) const override { return out<bool>(napi_is_array, js(o)); }
  bool isArrayBuffer(const Object &o) const override { return out<bool>(napi_is_arraybuffer, js(o)); }
  bool isFunction(const Object &o) const override { return out<napi_valuetype>(napi_typeof, js(o)) == napi_function; }
  Array getPropertyNames(const Object &o) override { return wrap<Array>(out(napi_get_property_names, js(o))); }
  WeakObject createWeakObject(const Object &o) override {
    auto v = js(o);
    return wrap<WeakObject>(out(napi_new_instance, out(napi_get_named_property, jsGlobal(), "WeakRef"), 1, &v));
  }
  Value lockWeakObject(const WeakObject &o) override { return value(invoke(js(o), "deref", {})); }
  Array createArray(size_t n) override { return wrap<Array>(out(napi_create_array_with_length, n)); }
  ArrayBuffer createArrayBuffer(std::shared_ptr<MutableBuffer> buf) override {
    auto owner = std::make_unique<std::shared_ptr<MutableBuffer>>(buf);
    auto array = out(napi_create_external_arraybuffer, buf->data(), buf->size(),
      [](napi_env, void *, void *p) { delete static_cast<std::shared_ptr<MutableBuffer> *>(p); }, owner.get());
    owner.release();
    return wrap<ArrayBuffer>(array);
  }
  size_t size(const Array &a) override { return out<uint32_t>(napi_get_array_length, js(a)); }
  size_t size(const ArrayBuffer &a) override { return out<size_t>(napi_get_arraybuffer_info, js(a), nullptr); }
  uint8_t *data(const ArrayBuffer &a) override {
    void *data;
    check(napi_get_arraybuffer_info(env, js(a), &data, nullptr));
    return static_cast<uint8_t *>(data);
  }
  Value getValueAtIndex(const Array &a, size_t i) override { return value(out(napi_get_element, js(a), i)); }
  void setValueAtIndexImpl(const Array &a, size_t i, const Value &v) override { check(napi_set_element(env, js(a), i, js(v))); }
  Function createFunctionFromHostFunction(const PropNameID &name, unsigned, HostFunctionType fn) override {
    return wrap<Function>(function(utf8(name), std::move(fn)));
  }
  Value apply(const Function &f, const Value *receiver, const Value *args, size_t count) {
    std::vector<napi_value> values;
    values.reserve(count);
    for (size_t i = 0; i < count; ++i) values.push_back(js(args[i]));
    return value(receiver ? out(napi_call_function, js(*receiver), js(f), count, values.data()) :
                            out(napi_new_instance, js(f), count, values.data()));
  }
  Value call(const Function &f, const Value &receiver, const Value *args, size_t n) override { return apply(f, &receiver, args, n); }
  Value callAsConstructor(const Function &f, const Value *args, size_t n) override { return apply(f, nullptr, args, n); }
  bool strictEquals(const Symbol &a, const Symbol &b) const override { return out<bool>(napi_strict_equals, js(a), js(b)); }
  bool strictEquals(const BigInt &a, const BigInt &b) const override { return out<bool>(napi_strict_equals, js(a), js(b)); }
  bool strictEquals(const String &a, const String &b) const override { return out<bool>(napi_strict_equals, js(a), js(b)); }
  bool strictEquals(const Object &a, const Object &b) const override { return out<bool>(napi_strict_equals, js(a), js(b)); }
  bool instanceOf(const Object &o, const Function &fn) override { return out<bool>(napi_instanceof, js(o), js(fn)); }
  void setExternalMemoryPressure(const Object &, size_t) override {}
  struct Script : PreparedJavaScript {
    std::shared_ptr<const Buffer> source;
    std::string url;
  };
public:
  explicit BunRuntime(napi_env env) : env(env), life(std::make_shared<Life>(this, env)) {
    auto map = out(napi_new_instance, out(napi_get_named_property, jsGlobal(), "WeakMap"), 0, nullptr);
    objects = out<napi_ref>(napi_create_reference, map, 1);
    enqueue = out<napi_ref>(napi_create_reference, out(napi_get_named_property, jsGlobal(), "queueMicrotask"), 1);
  }
  ~BunRuntime() override {
    life->drain(true);
    napi_delete_reference(env, objects);
    napi_delete_reference(env, enqueue);
  }
  Value evaluateJavaScript(const std::shared_ptr<const Buffer> &buffer, const std::string &) override {
    return value(out(napi_run_script, text(reinterpret_cast<const char *>(buffer->data()), buffer->size())));
  }
  std::shared_ptr<const PreparedJavaScript> prepareJavaScript(const std::shared_ptr<const Buffer> &source, std::string url) override {
    auto script = std::make_shared<Script>();
    script->source = source;
    script->url = std::move(url);
    return script;
  }
  Value evaluatePreparedJavaScript(const std::shared_ptr<const PreparedJavaScript> &prepared) override {
    auto &script = static_cast<const Script &>(*prepared);
    return evaluateJavaScript(script.source, script.url);
  }
  void queueMicrotask(const Function &callback) override {
    auto fn = js(callback);
    out(napi_call_function, jsGlobal(), out(napi_get_reference_value, enqueue), 1, &fn);
  }
  bool drainMicrotasks(int) override {
    life->drain();
    return true;
  }
  Object global() override { return wrap<Object>(jsGlobal()); }
  std::string description() override { return "Bun Node-API"; }
  bool isInspectable() override { return false; }
};
}

std::unique_ptr<facebook::jsi::Runtime> bunRuntime(napi_env env) {
  return std::make_unique<BunRuntime>(env);
}
