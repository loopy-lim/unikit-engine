#include "fonts.h"
#include <algorithm>
#include <cctype>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <unordered_set>
#include <vector>
#include <include/core/SkData.h>
#include <include/core/SkFontStyle.h>
#include <include/core/SkFontMgr.h>
#include <include/core/SkString.h>
#include <include/core/SkTypeface.h>
#include <include/ports/SkFontMgr_data.h>
#include <include/ports/SkFontMgr_empty.h>
#include <include/ports/SkFontMgr_fontconfig.h>
#include <include/ports/SkFontScanner_FreeType.h>
#include <modules/skparagraph/include/FontCollection.h>
#include <modules/skparagraph/include/TypefaceFontProvider.h>

namespace {
namespace fs = std::filesystem;
using skia::textlayout::FontCollection;
using skia::textlayout::TypefaceFontProvider;

struct FontRegistry {
  std::mutex mutex;
  sk_sp<SkFontMgr> fallback;
  sk_sp<TypefaceFontProvider> provider;
  sk_sp<FontCollection> collection;
  std::vector<SkString> defaults;
  std::unordered_map<std::string, uint32_t> ids;
  std::vector<std::string> names;
  std::unordered_set<std::string> loaded;
};

FontRegistry &registry() {
  static FontRegistry instance;
  return instance;
}

sk_sp<SkFontMgr> makeFallbackFontMgr() {
  auto manager = SkFontMgr_New_FontConfig(nullptr, SkFontScanner_Make_FreeType());
  if (manager) return manager;
  return SkFontMgr_New_Custom_Empty();
}

std::string lowerAscii(std::string value) {
  std::transform(value.begin(), value.end(), value.begin(), [](unsigned char c) { return char(std::tolower(c)); });
  return value;
}

bool multiWeightLatinSans(SkFontMgr &manager, const char *name, int &distinctWeights) {
  auto styles = manager.matchFamily(name);
  if (!styles) return false;
  bool seen[1001] = {};
  int count = 0;
  for (int i = 0; i < styles->count(); ++i) {
    SkFontStyle style;
    SkString styleName;
    styles->getStyle(i, &style, &styleName);
    if (style.slant() != SkFontStyle::kUpright_Slant) continue;
    int weight = std::clamp(style.weight(), 100, 1000);
    if (!seen[weight]) {
      seen[weight] = true;
      ++count;
    }
  }
  distinctWeights = count;
  if (count < 4) return false;
  auto regular = manager.matchFamilyStyle(
      name, SkFontStyle(SkFontStyle::kNormal_Weight, SkFontStyle::kNormal_Width, SkFontStyle::kUpright_Slant));
  return regular && !regular->isFixedPitch() && regular->unicharToGlyph('A') && regular->unicharToGlyph('g');
}

std::vector<SkString> buildDefaultFamilies(SkFontMgr &manager) {
  static constexpr const char *preferred[] = {
      "Inter", "Noto Sans", "Cantarell", "Ubuntu", "Adwaita Sans",
      "Roboto", "Open Sans", "Source Sans 3", "DejaVu Sans", "Liberation Sans"};
  std::vector<SkString> families;
  for (const char *name : preferred) {
    int weights = 0;
    if (multiWeightLatinSans(manager, name, weights)) {
      families.emplace_back(name);
      break;
    }
  }
  if (families.empty()) {
    std::vector<std::pair<int, std::string>> candidates;
    int total = manager.countFamilies();
    for (int i = 0; i < total; ++i) {
      SkString family;
      manager.getFamilyName(i, &family);
      if (!family.size()) continue;
      std::string name(family.c_str());
      auto lower = lowerAscii(name);
      if (lower.find("sans") == std::string::npos || lower.find("mono") != std::string::npos ||
          lower.find("serif") != std::string::npos || lower.find("cjk") != std::string::npos ||
          lower.find("emoji") != std::string::npos || lower.find("symbol") != std::string::npos)
        continue;
      int weights = 0;
      if (multiWeightLatinSans(manager, name.c_str(), weights)) candidates.emplace_back(weights, std::move(name));
    }
    if (!candidates.empty()) {
      std::sort(candidates.begin(), candidates.end(), [](const auto &a, const auto &b) {
        return a.first != b.first ? a.first > b.first : a.second < b.second;
      });
      families.emplace_back(candidates.front().second.c_str());
    }
  }
  families.emplace_back("sans-serif");
  return families;
}

void ensureLocked(FontRegistry &r) {
  if (!r.fallback) r.fallback = makeFallbackFontMgr();
  if (r.defaults.empty()) r.defaults = buildDefaultFamilies(*r.fallback);
  if (!r.provider) r.provider = sk_make_sp<TypefaceFontProvider>();
  if (!r.collection) {
    r.collection = sk_make_sp<FontCollection>();
    r.collection->setAssetFontManager(r.provider);
    r.collection->setDefaultFontManager(r.fallback, r.defaults);
  }
}

std::string lowerExtension(const fs::path &path) {
  auto ext = path.extension().string();
  std::transform(ext.begin(), ext.end(), ext.begin(), [](unsigned char c) { return std::tolower(c); });
  return ext;
}

bool isFontFile(const fs::path &path) {
  std::error_code error;
  if (!fs::is_regular_file(path, error) || error) return false;
  auto ext = lowerExtension(path);
  return ext == ".ttf" || ext == ".otf";
}

bool safeRelative(std::string_view path) {
  if (path.empty() || path.front() == '/') return false;
  for (size_t start = 0; start <= path.size();) {
    auto end = path.find('/', start);
    auto part = path.substr(start, end == std::string_view::npos ? path.size() - start : end - start);
    if (part == ".." || part == ".") return false;
    if (end == std::string_view::npos) break;
    start = end + 1;
  }
  return true;
}

void addPath(std::vector<fs::path> &paths, std::unordered_set<std::string> &seen, const fs::path &path) {
  std::error_code error;
  if (!isFontFile(path)) return;
  auto key = path.lexically_normal().string();
  if (seen.insert(key).second) paths.push_back(path);
}

void loadFonts(const fs::path &root, FontRegistry &r) {
  std::vector<fs::path> paths;
  std::unordered_set<std::string> seen;
  std::error_code error;
  auto list = root / ".unikit-fonts";
  if (fs::is_regular_file(list, error) && !error) {
    std::ifstream input(list, std::ios::binary);
    std::string content{std::istreambuf_iterator<char>(input), {}};
    size_t start = 0;
    while (start < content.size()) {
      auto end = content.find('\0', start);
      if (end == std::string::npos) end = content.size();
      std::string_view relative(content.data() + start, end - start);
      if (safeRelative(relative)) addPath(paths, seen, root / std::string(relative));
      start = end + 1;
    }
  }
  auto fonts = root / "fonts";
  if (fs::is_directory(fonts, error) && !error) {
    std::error_code iteratorError;
    for (fs::recursive_directory_iterator it(fonts, fs::directory_options::skip_permission_denied, iteratorError), end;
         !iteratorError && it != end; it.increment(iteratorError)) {
      std::error_code statusError;
      auto status = it->symlink_status(statusError);
      if (statusError) continue;
      if (fs::is_directory(status)) continue;
      if (!fs::is_regular_file(status)) continue;
      addPath(paths, seen, it->path());
    }
  }
  if (paths.empty()) return;
  std::sort(paths.begin(), paths.end());
  if (paths.size() > 128) paths.resize(128);
  size_t total = 0;
  constexpr size_t maxFile = 16u << 20;
  constexpr size_t maxTotal = 64u << 20;
  bool changed = false;
  for (const auto &path : paths) {
    auto normalized = path.lexically_normal().string();
    if (r.loaded.contains(normalized)) continue;
    std::error_code sizeError;
    auto size = fs::file_size(path, sizeError);
    if (sizeError || size > maxFile || size > maxTotal - total) continue;
    std::ifstream input(path, std::ios::binary);
    if (!input) continue;
    std::string bytes(size, '\0');
    input.read(bytes.data(), static_cast<std::streamsize>(size));
    if (static_cast<size_t>(input.gcount()) != size) continue;
    total += size;
    r.loaded.insert(normalized);
    auto data = SkData::MakeWithCopy(bytes.data(), bytes.size());
    if (!data) continue;
    sk_sp<SkData> datas[1] = {data};
    auto custom = SkFontMgr_New_Custom_Data(SkSpan<sk_sp<SkData>>(datas, 1));
    if (!custom) continue;
    sk_sp<SkTypeface> first;
    int families = custom->countFamilies();
    for (int i = 0; i < families; ++i) {
      SkString family;
      custom->getFamilyName(i, &family);
      auto styles = custom->createStyleSet(i);
      if (!styles) continue;
      for (int j = 0; j < styles->count(); ++j) {
        auto face = styles->createTypeface(j);
        if (!face) continue;
        if (!first) first = face;
        std::unordered_set<std::string> aliases;
        SkString embeddedFamily;
        face->getFamilyName(&embeddedFamily);
        if (embeddedFamily.size()) aliases.insert(embeddedFamily.c_str());
        SkString postScript;
        if (face->getPostScriptName(&postScript) && postScript.size()) aliases.insert(postScript.c_str());
        auto stem = path.stem().string();
        if (!stem.empty()) aliases.insert(stem);
        for (const auto &alias : aliases) {
          r.provider->registerTypeface(face, SkString(alias.c_str()));
          changed = true;
        }
      }
    }
    if (first) {
      SkString postScript;
      if (first->getPostScriptName(&postScript) && postScript.size()) {
        r.provider->registerTypeface(first, postScript);
        changed = true;
      }
    }
  }
  if (changed && r.collection) r.collection->clearCaches();
}
}

PlatformFonts platformFonts() {
  auto &r = registry();
  std::lock_guard lock(r.mutex);
  ensureLocked(r);
  return {r.fallback, "sans-serif"};
}

sk_sp<FontCollection> fontCollection() {
  auto &r = registry();
  std::lock_guard lock(r.mutex);
  ensureLocked(r);
  return r.collection;
}

std::vector<SkString> skiaDefaultFamilies() {
  auto &r = registry();
  std::lock_guard lock(r.mutex);
  ensureLocked(r);
  return r.defaults;
}

SkString skiaFontFamily(uint32_t id) {
  auto &r = registry();
  std::lock_guard lock(r.mutex);
  if (id == 0 || id > r.names.size()) return {};
  return SkString(r.names[id - 1].c_str());
}

void unikit_register_linux_fonts(const char *assetRoot) {
  if (!assetRoot || !*assetRoot) return;
  auto &r = registry();
  std::lock_guard lock(r.mutex);
  ensureLocked(r);
  std::error_code error;
  fs::path root(assetRoot);
  if (!fs::is_directory(root, error) || error) return;
  auto canonical = fs::weakly_canonical(root, error);
  if (!error) root = canonical;
  loadFonts(root, r);
}

extern "C" uint32_t fb_font_id(const uint8_t *bytes, uint32_t length) {
  if (!bytes || length == 0 || length > 256) return 0;
  std::string name(reinterpret_cast<const char *>(bytes), length);
  if (name.find('\0') != std::string::npos) return 0;
  auto &r = registry();
  std::lock_guard lock(r.mutex);
  if (auto found = r.ids.find(name); found != r.ids.end()) return found->second;
  if (r.names.size() >= 1024) return 0;
  auto id = uint32_t(r.names.size() + 1);
  r.names.push_back(name);
  r.ids.emplace(std::move(name), id);
  return id;
}
