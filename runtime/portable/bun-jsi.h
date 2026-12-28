#pragma once
#include <jsi/jsi.h>
#include <node_api.h>

std::unique_ptr<facebook::jsi::Runtime> bunRuntime(napi_env env);
