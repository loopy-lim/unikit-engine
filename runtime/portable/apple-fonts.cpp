#include "fonts.h"
#include <cstdint>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>
#include <include/core/SkString.h>
#include <include/ports/SkFontMgr_mac_ct.h>

namespace {
struct AppleFontRegistry {
  std::mutex mutex;
  std::unordered_map<std::string, uint32_t> ids;
  std::vector<std::string> names;
};

AppleFontRegistry &appleFonts() {
  static AppleFontRegistry registry;
  return registry;
}
}

PlatformFonts platformFonts() {
  return {SkFontMgr_New_CoreText(nullptr), "Helvetica Neue"};
}

SkString portableFontFamily(uint32_t id) {
  auto &r = appleFonts();
  std::lock_guard lock(r.mutex);
  if (id == 0 || id > r.names.size()) return {};
  return SkString(r.names[id - 1].c_str());
}

extern "C" uint32_t fb_font_id(const uint8_t *bytes, uint32_t length) {
  if (!bytes || length == 0 || length > 256) return 0;
  std::string name(reinterpret_cast<const char *>(bytes), length);
  if (name.find('\0') != std::string::npos) return 0;
  auto &r = appleFonts();
  std::lock_guard lock(r.mutex);
  if (auto found = r.ids.find(name); found != r.ids.end()) return found->second;
  if (r.names.size() >= 1024) return 0;
  auto id = uint32_t(r.names.size() + 1);
  r.names.push_back(name);
  r.ids.emplace(std::move(name), id);
  return id;
}
