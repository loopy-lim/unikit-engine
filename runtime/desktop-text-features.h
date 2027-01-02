#pragma once
#include <cstdint>
#include <string>
#include <vector>

namespace desktop_text {

inline constexpr uint32_t kFontVariantMask = 0x03FFFFFEu;

inline std::vector<std::string> fontFeatures(uint32_t variant) {
  std::vector<std::string> features;
  if (!variant || (variant & ~kFontVariantMask)) return features;
  if (variant & (1u << 1)) features.emplace_back("smcp");
  if (variant & (1u << 2)) features.emplace_back("onum");
  if (variant & (1u << 3)) features.emplace_back("lnum");
  if (variant & (1u << 4)) features.emplace_back("tnum");
  if (variant & (1u << 5)) features.emplace_back("pnum");
  for (unsigned bit = 6; bit <= 25; ++bit)
    if (variant & (1u << bit)) features.push_back("ss" + std::string(bit - 5 < 10 ? "0" : "") + std::to_string(bit - 5));
  return features;
}

inline std::string pangoFeatures(uint32_t variant) {
  std::string out;
  for (const auto &feature : fontFeatures(variant)) {
    if (!out.empty()) out += ',';
    out += feature + "=1";
  }
  return out;
}

inline std::string cssFeatures(uint32_t variant) {
  std::string out;
  for (const auto &feature : fontFeatures(variant)) {
    if (!out.empty()) out += ',';
    out += "\"" + feature + "\" 1";
  }
  return out;
}

}
