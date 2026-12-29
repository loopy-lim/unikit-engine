#pragma once
#include <jsi/jsi.h>
#include <string>
#include <utility>

std::pair<std::string, std::string> encodeMultipart(facebook::jsi::Runtime &rt, const facebook::jsi::Array &parts,
                                                    const std::string &assetRoot);
