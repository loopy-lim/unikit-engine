#include <node_api.h>
#include <unistd.h>

static napi_value pid(napi_env env, napi_callback_info info) {
  napi_value value;
  napi_create_int32(env, getpid(), &value);
  return value;
}

NAPI_MODULE_INIT() {
  napi_value module, function;
  napi_create_object(env, &module);
  napi_create_function(env, "pid", NAPI_AUTO_LENGTH, pid, NULL, &function);
  napi_set_named_property(env, module, "pid", function);
  napi_set_named_property(env, exports, "NativeProbe", module);
  return exports;
}
