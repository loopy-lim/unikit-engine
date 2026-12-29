#pragma once
#include <jsi/jsi.h>
#include <string>

void installBlobs(facebook::jsi::Runtime &rt);
std::string blobBytes(facebook::jsi::Runtime &rt, const facebook::jsi::Object &data);
facebook::jsi::Object receivedBlob(facebook::jsi::Runtime &rt, const facebook::jsi::String &base64,
                                   const std::string &type);
