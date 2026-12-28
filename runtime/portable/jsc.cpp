#include "host.h"
#include <jsc/JSCRuntime.h>

Host::Host(const char *init, const char *bundle, const char *app, float w, float h, float scale,
           std::string storage, const char *state)
    : Host(facebook::jsc::makeJSCRuntime(), init, bundle, app, w, h, scale, std::move(storage), state) {}
