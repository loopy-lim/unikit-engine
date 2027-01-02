#include "host.h"
#include "linux-skia.h"
#include "compositor.h"
#include <UnikitJSIBridge.hpp>
#include <hermes/hermes.h>
#include <jsi/jsilib.h>
#include <react/featureflags/ReactNativeFeatureFlags.h>
#include <react/featureflags/ReactNativeFeatureFlagsDefaults.h>
#include <sys/utsname.h>
#include <algorithm>
#include <atomic>
#include <charconv>
#include <chrono>
#include <cmath>
#include <cctype>
#include <cstdint>
#include <cstdlib>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <memory>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>
#include <include/core/SkBitmap.h>
#include <include/core/SkCanvas.h>
#include <include/core/SkData.h>
#include <include/core/SkImage.h>
#include <include/core/SkImageInfo.h>
#include <include/core/SkSurface.h>
#include <include/codec/SkCodec.h>
#include <include/codec/SkGifDecoder.h>
#include <include/codec/SkJpegDecoder.h>
#include <include/codec/SkPngDecoder.h>
#include <include/codec/SkWebpDecoder.h>

using namespace facebook::react;
namespace jsi = facebook::jsi;

void installNumberFormat(jsi::Runtime &);
std::function<void()> installNetwork(jsi::Runtime &, std::shared_ptr<CallInvoker>, const std::string &);
extern "C" size_t unikit_grapheme_bytes(const char *, size_t, bool);
extern "C" bool unikit_clipboard_write(const char *, size_t);
extern "C" bool unikit_clipboard_read(void *, void (*)(void *, const char *, size_t));
extern "C" void unikit_surface_set_sink(
    bool (*)(const char *, uint32_t, uint32_t, const uint8_t *, size_t),
    void (*)(const char *));

struct RemoteImage::Transfer {
  uint64_t id = 0;
  std::string uri;
};

struct EditSnapshot {
  std::string text;
  int start = 0, end = 0;
};

struct EditHistory {
  uint64_t generation = 0;
  std::vector<EditSnapshot> undo;
  std::vector<EditSnapshot> redo;
};

struct UnikitHost {
  UnikitHostCallbacks callbacks{};
  void *callback_ctx = nullptr;
  std::unique_ptr<Host> host;
  Compositor compositor;
  sk_sp<SkSurface> surface;
  SkiaVulkan *vulkan = nullptr;
  int surfaceWidth = 0, surfaceHeight = 0;
  bool gpuSurface = false;
  bool rendered = false;
  uint32_t cursor = 0;
  int hoverTag = 0;
  int pressedTag = 0;
  uint32_t pressedFlags = 0;
  bool imeAllowed = false;
  bool pointerDown = false;
  std::chrono::steady_clock::time_point deadline = std::chrono::steady_clock::time_point::max();
  mutable std::chrono::steady_clock::time_point frameDeadline = std::chrono::steady_clock::time_point::max();
  std::chrono::steady_clock::time_point lastFrame = std::chrono::steady_clock::time_point::min();
  std::chrono::microseconds frameInterval{16667};
  bool uncapped = false;
  std::string app, bundleDir, storagePath;
  float logicalWidth = 0, logicalHeight = 0, logicalScale = 1;
  bool dark = false;
  std::string fatalError, fatalTitle, fatalMessage, fatalStack;
  int draggingInput = 0, dragAnchor = 0;
  int draggingText = 0, textDragAnchor = 0;
  std::unordered_map<int, EditHistory> history;
  bool shiftHeld = false;
  int lastClickTag = 0, clickCount = 0;
  float lastClickX = 0, lastClickY = 0;
  std::chrono::steady_clock::time_point lastClickAt = std::chrono::steady_clock::time_point::min();
  std::chrono::steady_clock::time_point caretBlinkAt = std::chrono::steady_clock::time_point::max();
  int blinkInput = 0;
  mutable uint64_t accessibilityRevision = 1;
  mutable uint64_t accessibilitySceneRevision = 0;
  mutable int accessibilityFocus = -1;
  mutable int accessibilityInput = -1;
  uint64_t lastSurfaceRevision = 0;
};

namespace {
using Clock = std::chrono::steady_clock;
constexpr size_t maxImageBytes = 16u << 20;
constexpr auto caretBlinkInterval = std::chrono::milliseconds(530);
constexpr std::string_view kLiveSurfacePrefix = "unikit-surface://";
constexpr size_t kMaxLiveSurfaces = 16;
constexpr uint32_t kMaxLiveSurfaceEdge = 8192;
constexpr uint64_t kMaxLiveSurfacePixels = 16777216ULL;

struct LiveSurfaceEntry {
  sk_sp<SkImage> image;
  uint64_t revision = 0;
};

struct SurfaceHostObserver {
  UnikitHost *host = nullptr;
  void (*request_redraw)(void *) = nullptr;
  void *ctx = nullptr;
};

std::mutex g_surfaceMutex;
std::unordered_map<std::string, LiveSurfaceEntry> g_liveSurfaces;
std::atomic<uint64_t> g_surfaceGlobalRevision{0};
std::mutex g_surfaceHostsMutex;
std::vector<SurfaceHostObserver> g_surfaceHosts;

bool validSurfaceName(std::string_view name) {
  if (name.empty() || name.size() > 128) return false;
  for (unsigned char c : name) {
    bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
              (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-';
    if (!ok) return false;
  }
  return true;
}

void notifyLiveSurfaceRedraw() {
  std::vector<std::pair<void (*)(void *), void *>> targets;
  {
    std::lock_guard lock(g_surfaceHostsMutex);
    targets.reserve(g_surfaceHosts.size());
    for (const auto &entry : g_surfaceHosts) {
      if (entry.request_redraw) targets.emplace_back(entry.request_redraw, entry.ctx);
    }
  }
  for (const auto &[cb, ctx] : targets) {
    cb(ctx);
  }
}

bool skiaSurfacePublishRgba(const char *rawName, uint32_t width, uint32_t height,
                            const uint8_t *rgba, size_t len) {
  if (!rawName || !rgba || width == 0 || height == 0 ||
      width > kMaxLiveSurfaceEdge || height > kMaxLiveSurfaceEdge) {
    return false;
  }
  uint64_t pixels = uint64_t(width) * uint64_t(height);
  if (pixels == 0 || pixels > kMaxLiveSurfacePixels) return false;
  size_t expected = size_t(pixels) * 4u;
  if (len != expected) return false;
  std::string_view name(rawName);
  if (!validSurfaceName(name)) return false;
  auto data = SkData::MakeWithCopy(rgba, len);
  if (!data) return false;
  auto info = SkImageInfo::Make(int(width), int(height), kRGBA_8888_SkColorType, kOpaque_SkAlphaType);
  auto image = SkImages::RasterFromData(info, std::move(data), size_t(width) * 4u);
  if (!image) return false;
  {
    std::lock_guard lock(g_surfaceMutex);
    auto it = g_liveSurfaces.find(std::string(name));
    if (it == g_liveSurfaces.end() && g_liveSurfaces.size() >= kMaxLiveSurfaces) return false;
    uint64_t next = g_surfaceGlobalRevision.fetch_add(1, std::memory_order_acq_rel) + 1;
    if (it == g_liveSurfaces.end()) {
      g_liveSurfaces.emplace(std::string(name), LiveSurfaceEntry{std::move(image), next});
    } else {
      it->second.image = std::move(image);
      it->second.revision = next;
    }
  }
  notifyLiveSurfaceRedraw();
  return true;
}

void skiaSurfaceRemove(const char *rawName) {
  if (!rawName) return;
  std::string_view name(rawName);
  if (!validSurfaceName(name)) return;
  bool removed = false;
  {
    std::lock_guard lock(g_surfaceMutex);
    removed = g_liveSurfaces.erase(std::string(name)) > 0;
    if (removed) g_surfaceGlobalRevision.fetch_add(1, std::memory_order_acq_rel);
  }
  if (removed) notifyLiveSurfaceRedraw();
}

void registerSurfaceHost(UnikitHost *host) {
  if (!host) return;
  unikit_surface_set_sink(&skiaSurfacePublishRgba, &skiaSurfaceRemove);
  std::lock_guard lock(g_surfaceHostsMutex);
  g_surfaceHosts.push_back(SurfaceHostObserver{host, host->callbacks.request_redraw, host->callback_ctx});
}

void unregisterSurfaceHost(UnikitHost *host) {
  std::lock_guard lock(g_surfaceHostsMutex);
  std::erase_if(g_surfaceHosts, [host](const SurfaceHostObserver &entry) { return entry.host == host; });
}

struct DesktopFlags final : ReactNativeFeatureFlagsDefaults {
  bool shouldPressibilityUseW3CPointerEventsForHover() override { return true; }
};

uint64_t nowNs() {
  return std::chrono::duration_cast<std::chrono::nanoseconds>(Clock::now().time_since_epoch()).count();
}

int base64Value(unsigned char c) {
  if (c >= 'A' && c <= 'Z') return c - 'A';
  if (c >= 'a' && c <= 'z') return c - 'a' + 26;
  if (c >= '0' && c <= '9') return c - '0' + 52;
  if (c == '+') return 62;
  if (c == '/') return 63;
  return -1;
}

bool decodeBase64(std::string_view input, std::string &output) {
  output.clear();
  if (input.empty()) return true;
  output.reserve(input.size() / 4 * 3 + 3);
  int buffer = 0, bits = 0;
  size_t padding = 0;
  for (unsigned char c : input) {
    if (c == '=') {
      ++padding;
      if (padding > 2) return false;
      continue;
    }
    if (padding) return false;
    int value = base64Value(c);
    if (value < 0) return false;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output.push_back(static_cast<char>((buffer >> bits) & 0xff));
    }
  }
  if (bits >= 6) return false;
  return true;
}

bool readLe24(const uint8_t *p, uint32_t &out) {
  out = uint32_t(p[0]) | (uint32_t(p[1]) << 8) | (uint32_t(p[2]) << 16);
  return true;
}
bool imageWithin(uint32_t w, uint32_t h) { return w >= 1 && h >= 1 && w <= 4096 && h <= 4096; }
bool staticWebpSize(const uint8_t *bytes, size_t length, uint32_t &outW, uint32_t &outH) {
  if (length < 12 || std::memcmp(bytes, "RIFF", 4) != 0 || std::memcmp(bytes + 8, "WEBP", 4) != 0)
    return false;
  uint32_t declared = uint32_t(bytes[4]) | (uint32_t(bytes[5]) << 8) | (uint32_t(bytes[6]) << 16) |
                      (uint32_t(bytes[7]) << 24);
  if (declared > length - 8 || declared < 4) return false;
  size_t end = 8 + size_t(declared);
  size_t pos = 12;
  bool first = true, hasImage = false, hasCanvas = false;
  uint32_t canvasW = 0, canvasH = 0, imageW = 0, imageH = 0;
  while (pos < end) {
    if (end - pos < 8) return false;
    const uint8_t *tag = bytes + pos;
    uint32_t size = uint32_t(bytes[pos + 4]) | (uint32_t(bytes[pos + 5]) << 8) |
                    (uint32_t(bytes[pos + 6]) << 16) | (uint32_t(bytes[pos + 7]) << 24);
    pos += 8;
    if (size > end - pos) return false;
    const uint8_t *payload = bytes + pos;
    if (std::memcmp(tag, "VP8X", 4) == 0) {
      if (!first || size != 10) return false;
      if (payload[0] & 0x02) return false;
      uint32_t w3, h3;
      readLe24(payload + 4, w3);
      readLe24(payload + 7, h3);
      canvasW = 1 + w3;
      canvasH = 1 + h3;
      if (!imageWithin(canvasW, canvasH)) return false;
      hasCanvas = true;
    } else if (std::memcmp(tag, "ANIM", 4) == 0 || std::memcmp(tag, "ANMF", 4) == 0) {
      return false;
    } else if (std::memcmp(tag, "VP8 ", 4) == 0) {
      if (hasImage) return false;
      if (size < 10 || (payload[0] & 1) || payload[3] != 0x9d || payload[4] != 0x01 || payload[5] != 0x2a)
        return false;
      imageW = (uint32_t(payload[6]) | (uint32_t(payload[7]) << 8)) & 0x3fff;
      imageH = (uint32_t(payload[8]) | (uint32_t(payload[9]) << 8)) & 0x3fff;
      if (!imageWithin(imageW, imageH)) return false;
      hasImage = true;
    } else if (std::memcmp(tag, "VP8L", 4) == 0) {
      if (hasImage) return false;
      if (size < 5 || payload[0] != 0x2f) return false;
      uint32_t bits = uint32_t(payload[1]) | (uint32_t(payload[2]) << 8) |
                      (uint32_t(payload[3]) << 16) | (uint32_t(payload[4]) << 24);
      if (bits >> 29) return false;
      imageW = 1 + (bits & 0x3fff);
      imageH = 1 + ((bits >> 14) & 0x3fff);
      if (!imageWithin(imageW, imageH)) return false;
      hasImage = true;
    }
    pos += size;
    if (size & 1) {
      if (pos >= end) return false;
      ++pos;
    }
    first = false;
  }
  if (!hasImage) return false;
  if (hasCanvas) {
    outW = canvasW;
    outH = canvasH;
  } else {
    outW = imageW;
    outH = imageH;
  }
  return imageWithin(outW, outH);
}
bool skipGifSubBlocks(const uint8_t *bytes, size_t length, size_t &pos) {
  while (true) {
    if (pos >= length) return false;
    uint8_t count = bytes[pos++];
    if (!count) return true;
    if (count > length - pos) return false;
    pos += count;
  }
}
bool validateGifLzw(const std::vector<uint8_t> &data, uint8_t minCode, uint64_t pixels) {
  if (minCode < 2 || minCode > 8 || !pixels) return false;
  size_t bitPos = 0;
  auto readBits = [&](int count) -> int {
    if (bitPos + size_t(count) > data.size() * 8) return -1;
    uint32_t value = 0;
    for (int i = 0; i < count; ++i) {
      size_t bit = bitPos + size_t(i);
      if ((data[bit / 8] >> (bit % 8)) & 1) value |= 1u << i;
    }
    bitPos += size_t(count);
    return int(value);
  };
  const int clear = 1 << minCode;
  const int endCode = clear + 1;
  int codeSize = minCode + 1;
  int next = endCode + 1;
  int prev = -1;
  int lengths[4096] = {};
  auto reset = [&] {
    std::fill(std::begin(lengths), std::end(lengths), 0);
    for (int i = 0; i < clear; ++i) lengths[i] = 1;
    codeSize = minCode + 1;
    next = endCode + 1;
    prev = -1;
  };
  reset();
  uint64_t produced = 0;
  while (true) {
    int code = readBits(codeSize);
    if (code < 0) return false;
    if (code == clear) {
      reset();
      continue;
    }
    if (code == endCode) return produced == pixels;
    int len = 0;
    if (code < next && lengths[code] > 0) len = lengths[code];
    else if (code == next && prev >= 0) len = lengths[prev] + 1;
    else return false;
    if (prev >= 0 && next < 4096) {
      lengths[next] = lengths[prev] + 1;
      ++next;
      if (next == (1 << codeSize) && codeSize < 12) ++codeSize;
    }
    produced += uint64_t(len);
    if (produced > pixels) return false;
    prev = code;
  }
}
bool staticGifSize(const uint8_t *bytes, size_t length, uint32_t &outW, uint32_t &outH) {
  if (length < 13) return false;
  if (std::memcmp(bytes, "GIF87a", 6) != 0 && std::memcmp(bytes, "GIF89a", 6) != 0) return false;
  uint32_t canvasW = uint32_t(bytes[6]) | (uint32_t(bytes[7]) << 8);
  uint32_t canvasH = uint32_t(bytes[8]) | (uint32_t(bytes[9]) << 8);
  if (!imageWithin(canvasW, canvasH)) return false;
  size_t pos = 13;
  if (bytes[10] & 0x80) {
    size_t table = 3u * (1u << ((bytes[10] & 7) + 1));
    if (table > length - pos) return false;
    pos += table;
  }
  bool hasImage = false, ended = false;
  int frames = 0;
  while (pos < length) {
    uint8_t marker = bytes[pos++];
    if (marker == 0x3b) {
      ended = true;
      break;
    }
    if (marker == 0x21) {
      if (pos >= length || !skipGifSubBlocks(bytes, length, ++pos)) return false;
      continue;
    }
    if (marker != 0x2c || length - pos < 10) return false;
    if (++frames > 256) return false;
    uint32_t left = uint32_t(bytes[pos]) | (uint32_t(bytes[pos + 1]) << 8);
    uint32_t top = uint32_t(bytes[pos + 2]) | (uint32_t(bytes[pos + 3]) << 8);
    uint32_t frameW = uint32_t(bytes[pos + 4]) | (uint32_t(bytes[pos + 5]) << 8);
    uint32_t frameH = uint32_t(bytes[pos + 6]) | (uint32_t(bytes[pos + 7]) << 8);
    uint8_t packed = bytes[pos + 8];
    pos += 9;
    if (!imageWithin(frameW, frameH) || uint64_t(left) + frameW > canvasW ||
        uint64_t(top) + frameH > canvasH)
      return false;
    if (packed & 0x80) {
      size_t table = 3u * (1u << ((packed & 7) + 1));
      if (table > length - pos) return false;
      pos += table;
    }
    if (pos >= length) return false;
    uint8_t minCode = bytes[pos++];
    std::vector<uint8_t> compressed;
    while (true) {
      if (pos >= length) return false;
      uint8_t count = bytes[pos++];
      if (!count) break;
      if (count > length - pos) return false;
      compressed.insert(compressed.end(), bytes + pos, bytes + pos + count);
      pos += count;
    }
    if (!validateGifLzw(compressed, minCode, uint64_t(frameW) * frameH)) return false;
    hasImage = true;
  }
  if (!hasImage || !ended || pos != length) return false;
  outW = canvasW;
  outH = canvasH;
  return true;
}

DecodedImage decodeBytes(const uint8_t *bytes, size_t length) {
  if (!bytes || !length || length > maxImageBytes) return {};
  auto data = SkData::MakeWithCopy(bytes, length);
  if (!data) return {};
  SkCodec::Result result = SkCodec::kSuccess;
  std::unique_ptr<SkCodec> codec;
  bool webp = false, gif = false;
  uint32_t validatedW = 0, validatedH = 0;
  if (length >= 12 && std::memcmp(bytes, "RIFF", 4) == 0 && std::memcmp(bytes + 8, "WEBP", 4) == 0) {
    webp = true;
    if (!staticWebpSize(bytes, length, validatedW, validatedH)) { validatedW = 0; validatedH = 0; }
    codec = SkWebpDecoder::Decode(data, &result);
  } else if (length >= 6 && (std::memcmp(bytes, "GIF87a", 6) == 0 || std::memcmp(bytes, "GIF89a", 6) == 0)) {
    gif = true;
    if (!staticGifSize(bytes, length, validatedW, validatedH)) return {};
    codec = SkGifDecoder::Decode(data, &result);
  } else if (length >= 8 && bytes[0] == 0x89 && bytes[1] == 'P' && bytes[2] == 'N' && bytes[3] == 'G') {
    codec = SkPngDecoder::Decode(data, &result);
  } else if (length >= 3 && bytes[0] == 0xff && bytes[1] == 0xd8 && bytes[2] == 0xff) {
    codec = SkJpegDecoder::Decode(data, &result);
  } else {
    return {};
  }
  if (!codec || result != SkCodec::kSuccess) return {};
  auto info = codec->getInfo();
  if (info.width() <= 0 || info.height() <= 0 || info.width() > 4096 || info.height() > 4096) return {};
  if (validatedW && (uint32_t(info.width()) != validatedW || uint32_t(info.height()) != validatedH)) return {};
  const int frames = codec->getFrameCount();
  if (frames <= 0 || frames > 256) return {};
  if (frames == 1) {
    auto image = std::get<0>(codec->getImage(info));
    if (!image) return {};
    return {image->makeRasterImage(), nullptr};
  }
  auto frameInfos = codec->getFrameInfo();
  if (int(frameInfos.size()) != frames || uint64_t(info.width()) * info.height() * frames > (64ull << 20)) return {};
  auto animation = std::make_shared<ImageAnimation>();
  animation->frames.reserve(frames);
  animation->durations.reserve(frames);
  for (int i = 0; i < frames; ++i) {
    SkCodec::Options options;
    options.fFrameIndex = i;
    options.fPriorFrame = SkCodec::kNoFrame;
    auto [image, frameResult] = codec->getImage(info, &options);
    if (!image || frameResult != SkCodec::kSuccess) return {};
    auto raster = image->makeRasterImage();
    if (!raster) return {};
    animation->frames.push_back(std::move(raster));
    int duration = frameInfos[size_t(i)].fDuration;
    if (duration <= 0) duration = 100;
    animation->durations.push_back(std::clamp(duration, 1, 60000));
  }
  return {animation->frames.front(), std::move(animation)};
}

bool readImageFile(const std::filesystem::path &path, std::string &bytes) {
  std::error_code error;
  auto status = std::filesystem::symlink_status(path, error);
  if (error || !std::filesystem::is_regular_file(status)) return false;
  auto size = std::filesystem::file_size(path, error);
  if (error || size > maxImageBytes) return false;
  std::ifstream input(path, std::ios::binary);
  if (!input) return false;
  bytes.resize(size_t(size));
  input.read(bytes.data(), static_cast<std::streamsize>(size));
  return input.gcount() == static_cast<std::streamsize>(size);
}

bool allowedRemote(std::string_view uri) {
  if (uri.size() > 8192 || !(uri.starts_with("https://") || uri.starts_with("http://"))) return false;
  for (unsigned char c : uri) if (c <= 32 || c == 127 || c == '\\') return false;
  if (uri.starts_with("https://")) return true;
  const char *port = std::getenv("UNIKIT_DESKTOP_IMAGE_LOOPBACK_PORT");
  if (!port || !*port) return false;
  std::string ipv4 = std::string("http://127.0.0.1:") + port;
  std::string ipv6 = std::string("http://[::1]:") + port;
  return uri.starts_with(ipv4) || uri.starts_with(ipv6);
}

int utf16Length(const std::string &text) { return utf16Units(text); }

std::pair<size_t, size_t> selectionBytes(const Scene::Node &node) {
  auto byteAt = [&](int offset, bool roundUp) {
    size_t i = 0;
    int pos = 0;
    while (i < node.text.size() && pos < offset) {
      unsigned char c = node.text[i];
      int len = c < 0x80 ? 1 : (c >> 5) == 0x6 ? 2 : (c >> 4) == 0xe ? 3 : (c >> 3) == 0x1e ? 4 : 1;
      if (i + len > node.text.size()) len = 1;
      int next = pos + (len == 4 ? 2 : 1);
      if (!roundUp && next > offset) break;
      i += len;
      pos = next;
    }
    return i;
  };
  int start = node.start < 0 ? 0 : node.start;
  int end = std::max(start, node.end);
  return {byteAt(start, false), byteAt(end, true)};
}

std::optional<std::string> readClipboard() {
  std::string value;
  if (!unikit_clipboard_read(&value, [](void *out, const char *bytes, size_t len) {
        static_cast<std::string *>(out)->assign(bytes, len);
      })) return {};
  return value;
}

void focus(Host &host, int tag) {
  auto &scene = host.scene;
  if (scene.activeInput == tag) return;
  if (scene.activeInput) {
    auto it = scene.nodes.find(scene.activeInput);
    if (it != scene.nodes.end()) {
      it->second.preedit.clear();
      int end = utf16Length(it->second.text);
      host.edit(scene.activeInput, 4, {}, end, end);
    }
  }
  if (!tag || !scene.nodes.contains(tag)) return;
  auto &node = scene.nodes.at(tag);
  if (node.props.kind != 6 || !node.props.input_limit) return;
  int units = utf16Length(node.text);
  node.start = node.start < 0 ? units : std::min(node.start, units);
  node.end = std::clamp(node.end, node.start, units);
  host.edit(tag, 1, {}, node.start, node.end);
}

void preedit(Host &host, std::string value) {
  auto &scene = host.scene;
  if (!scene.activeInput) return;
  auto it = scene.nodes.find(scene.activeInput);
  if (it == scene.nodes.end()) return;
  auto &node = it->second;
  if ((node.props.input_flags & 2) || !node.props.input_limit || value.size() > FB_MAX_INPUT_BYTES) value.clear();
  if (node.preedit == value) return;
  node.preedit = std::move(value);
  scene.changed(scene.activeInput);
}

uint32_t firstCodepoint(std::string_view text);
int wordClass(std::string_view cluster);
std::pair<int, int> wordRange(const std::string &text, int offset);
bool canFocusTag(const Scene &scene, int tag);
int topModal(const Scene &scene);
bool inActiveOverlay(const Scene &scene, int tag);
fb_input makeInput(const Scene &scene, int tag, uint32_t phase, float x, float y, uint32_t flags);
void requestRedraw(UnikitHost *self);

size_t stepWordLeft(const std::string &text, size_t cursor) {
  auto prevCluster = [&](size_t pos) {
    size_t step = unikit_grapheme_bytes(text.data(), pos, true);
    return step ? pos - step : 0;
  };
  while (cursor > 0) {
    size_t prev = prevCluster(cursor);
    if (wordClass(std::string_view(text).substr(prev, cursor - prev)) != 0) break;
    cursor = prev;
  }
  if (cursor == 0) return 0;
  size_t first = prevCluster(cursor);
  int cls = wordClass(std::string_view(text).substr(first, cursor - first));
  cursor = first;
  while (cursor > 0) {
    size_t prev = prevCluster(cursor);
    if (wordClass(std::string_view(text).substr(prev, cursor - prev)) != cls) break;
    cursor = prev;
  }
  return cursor;
}

size_t stepWordRight(const std::string &text, size_t cursor) {
  auto nextCluster = [&](size_t pos) {
    size_t step = unikit_grapheme_bytes(text.data() + pos, text.size() - pos, false);
    return step ? pos + step : text.size();
  };
  while (cursor < text.size()) {
    size_t next = nextCluster(cursor);
    if (wordClass(std::string_view(text).substr(cursor, next - cursor)) != 0) break;
    cursor = next;
  }
  if (cursor >= text.size()) return text.size();
  size_t first = nextCluster(cursor);
  int cls = wordClass(std::string_view(text).substr(cursor, first - cursor));
  cursor = first;
  while (cursor < text.size()) {
    size_t next = nextCluster(cursor);
    if (wordClass(std::string_view(text).substr(cursor, next - cursor)) != cls) break;
    cursor = next;
  }
  return cursor;
}

size_t stepVerticalLine(const std::string &text, size_t cursor, bool up) {
  size_t lineStart = text.rfind('\n', cursor == 0 ? 0 : cursor - 1);
  if (cursor == 0 || lineStart == std::string::npos) lineStart = 0;
  else ++lineStart;
  size_t col = 0;
  for (size_t p = lineStart; p < cursor;) {
    size_t step = unikit_grapheme_bytes(text.data() + p, cursor - p, false);
    if (!step) break;
    ++col;
    p += step;
  }
  size_t targetStart = 0, targetEnd = 0;
  if (up) {
    if (lineStart == 0) return 0;
    targetEnd = lineStart - 1;
    size_t prevBreak = targetEnd == 0 ? std::string::npos : text.rfind('\n', targetEnd - 1);
    targetStart = prevBreak == std::string::npos ? 0 : prevBreak + 1;
  } else {
    size_t nextBreak = text.find('\n', cursor);
    if (nextBreak == std::string::npos) return text.size();
    targetStart = nextBreak + 1;
    size_t endBreak = text.find('\n', targetStart);
    targetEnd = endBreak == std::string::npos ? text.size() : endBreak;
  }
  size_t p = targetStart;
  for (size_t c = 0; c < col && p < targetEnd; ++c) {
    size_t step = unikit_grapheme_bytes(text.data() + p, targetEnd - p, false);
    if (!step) break;
    p += step;
  }
  return p;
}

void pruneHistory(UnikitHost *self) {
  if (!self || !self->host) return;
  const auto &nodes = self->host->scene.nodes;
  std::erase_if(self->history, [&](const auto &entry) {
    auto it = nodes.find(entry.first);
    if (it == nodes.end()) return true;
    const auto &p = it->second.props;
    return p.kind != 6 || (p.input_flags & 2) != 0 || p.generation != entry.second.generation;
  });
}

void pushHistory(UnikitHost *self, int tag, uint64_t generation, uint32_t inputFlags, const std::string &text, int start, int end) {
  if (inputFlags & 2) {
    self->history.erase(tag);
    return;
  }
  auto &h = self->history[tag];
  if (h.generation != generation) {
    h.generation = generation;
    h.undo.clear();
    h.redo.clear();
  }
  if (h.undo.size() >= 64) h.undo.erase(h.undo.begin());
  h.undo.push_back({text, start, end});
  h.redo.clear();
}

void key(UnikitHost *self, Host &host, const std::string &key, std::string text, bool shift) {
  int tag = host.scene.activeInput;
  if (!tag) return;
  auto it = host.scene.nodes.find(tag);
  if (it == host.scene.nodes.end()) return;
  auto &node = it->second;
  auto &p = node.props;
  if (!p.input_limit) return;
  auto value = node.text;
  int units = utf16Length(value);
  int start = std::clamp(node.start, 0, units), end = std::clamp(node.end, start, units);
  auto [first, last] = selectionBytes(node);
  if (key == "Undo" || key == "Redo") {
    if (p.input_flags & 2) {
      self->history.erase(tag);
      return;
    }
    auto hit = self->history.find(tag);
    if (hit == self->history.end() || hit->second.generation != p.generation) return;
    auto &h = hit->second;
    auto &from = key == "Undo" ? h.undo : h.redo;
    auto &to = key == "Undo" ? h.redo : h.undo;
    if (from.empty()) return;
    auto snap = std::move(from.back());
    from.pop_back();
    int restoredUnits = utf16Length(snap.text);
    if (snap.text.size() > FB_MAX_INPUT_BYTES || restoredUnits > int(p.input_limit)) return;
    to.push_back({value, start, end});
    node.caretAtStart = false;
    node.start = std::clamp(snap.start, 0, restoredUnits);
    node.end = std::clamp(snap.end, node.start, restoredUnits);
    host.edit(tag, 2, std::move(snap.text), node.start, node.end);
    return;
  }
  bool multiline = (p.input_flags & 1) && !(p.input_flags & 2);
  if (key == "SelectAll" || key == "ArrowLeft" || key == "ArrowRight" || key == "ArrowUp" || key == "ArrowDown" ||
      key == "Home" || key == "End" || key == "WordLeft" || key == "WordRight") {
    int anchor = node.caretAtStart ? end : start;
    auto cursor = node.caretAtStart ? first : last;
    if (key == "SelectAll") {
      anchor = 0;
      cursor = value.size();
      shift = true;
    } else if (key == "Home") {
      if (multiline) {
        size_t lb = cursor == 0 ? std::string::npos : value.rfind('\n', cursor - 1);
        cursor = lb == std::string::npos ? 0 : lb + 1;
      } else cursor = 0;
    } else if (key == "End") {
      if (multiline) {
        size_t nb = value.find('\n', cursor);
        cursor = nb == std::string::npos ? value.size() : nb;
      } else cursor = value.size();
    } else if (key == "ArrowUp" || key == "ArrowDown") {
      if (!multiline) cursor = key == "ArrowUp" ? 0 : value.size();
      else cursor = stepVerticalLine(value, cursor, key == "ArrowUp");
    } else if (key == "WordLeft") {
      cursor = stepWordLeft(value, cursor);
    } else if (key == "WordRight") {
      cursor = stepWordRight(value, cursor);
    } else if (!shift && first != last) cursor = key == "ArrowLeft" ? first : last;
    else if (key == "ArrowLeft") cursor -= unikit_grapheme_bytes(value.data(), cursor, true);
    else cursor += unikit_grapheme_bytes(value.data() + cursor, value.size() - cursor, false);
    int next = utf16Length(value.substr(0, cursor));
    if (!shift) anchor = next;
    node.caretAtStart = next < anchor;
    node.start = std::min(anchor, next);
    node.end = std::max(anchor, next);
    host.scene.changed(tag);
    host.edit(tag, 5, {}, node.start, node.end);
    return;
  }
  if (key == "Paste") {
    auto content = readClipboard();
    if (!content || content->empty()) return;
    text = std::move(*content);
    if (!multiline) {
      std::erase(text, '\r');
      std::replace(text.begin(), text.end(), '\n', ' ');
    } else {
      std::string normalized;
      normalized.reserve(text.size());
      for (size_t i = 0; i < text.size(); ++i) {
        unsigned char c = static_cast<unsigned char>(text[i]);
        if (c == '\r') {
          if (i + 1 < text.size() && text[i + 1] == '\n') ++i;
          normalized.push_back('\n');
        } else if (c == '\n' || c >= 32) {
          normalized.push_back(static_cast<char>(c));
        }
      }
      text = std::move(normalized);
    }
    if (text.empty()) return;
  } else if (key == "Copy" || key == "Cut") {
    if (start == end || (p.input_flags & 2)) return;
    text.clear();
  } else if (key == "Enter") {
    auto flags = p.input_flags;
    if (flags & 12) {
      host.edit(tag, 3, {}, start, end);
      if (flags & 8) focus(host, 0);
      return;
    }
    if (!(flags & 1)) return;
    text = "\n";
  } else if (key == "Backspace" || key == "Delete" || key == "WordBackspace" || key == "WordDelete") {
    text.clear();
  } else if (text.empty() || static_cast<unsigned char>(text[0]) < 32) return;
  if (key == "Copy" || key == "Cut") {
    if (!unikit_clipboard_write(value.data() + first, last - first) || key == "Copy") return;
  }
  if (first == last) {
    if (key == "Backspace") first -= unikit_grapheme_bytes(value.data(), first, true);
    else if (key == "Delete") last += unikit_grapheme_bytes(value.data() + last, value.size() - last, false);
    else if (key == "WordBackspace") first = stepWordLeft(value, first);
    else if (key == "WordDelete") last = stepWordRight(value, last);
  }
  std::string before = value;
  value.replace(first, last - first, text);
  if (value.size() > FB_MAX_INPUT_BYTES || utf16Length(value) > int(p.input_limit)) return;
  if (value != before) pushHistory(self, tag, p.generation, p.input_flags, before, start, end);
  node.caretAtStart = false;
  node.start = node.end = utf16Length(value.substr(0, first + text.size()));
  host.edit(tag, 2, std::move(value), node.start, node.end);
}

void notifyIme(UnikitHost *self) {
  if (!self || !self->host || !self->callbacks.set_ime_allowed) return;
  auto &scene = self->host->scene;
  bool allowed = false;
  if (scene.activeInput) {
    auto it = scene.nodes.find(scene.activeInput);
    if (it != scene.nodes.end()) {
      const auto &p = it->second.props;
      allowed = p.kind == 6 && p.input_limit != 0 && !(p.input_flags & 2);
    }
  }
  if (allowed != self->imeAllowed) {
    self->imeAllowed = allowed;
    self->callbacks.set_ime_allowed(self->callback_ctx, allowed);
  }
}

void syncFocus(UnikitHost *self) {
  if (!self || !self->host) return;
  pruneHistory(self);
  auto &scene = self->host->scene;
  if (auto tag = std::exchange(scene.focusRequest, {})) focus(*self->host, *tag);
  if (scene.activeInput != self->blinkInput) {
    int before = self->blinkInput;
    self->blinkInput = scene.activeInput;
    scene.caretVisible = true;
    self->caretBlinkAt = scene.activeInput ? Clock::now() + caretBlinkInterval : Clock::time_point::max();
    if (scene.activeInput && scene.nodes.contains(scene.activeInput)) scene.changed(scene.activeInput);
    if (before && scene.nodes.contains(before)) scene.changed(before);
    if (scene.activeInput) scene.focusedTag = scene.activeInput;
    else if (scene.focusedTag == before) scene.focusedTag = 1;
    if (self->callbacks.request_redraw) self->callbacks.request_redraw(self->callback_ctx);
  }
  notifyIme(self);
}

bool localPoint(const Scene &scene, int tag, float x, float y, float &lx, float &ly) {
  std::vector<int> path;
  for (int t = tag; t != 1;) {
    auto it = scene.nodes.find(t);
    if (it == scene.nodes.end()) return false;
    path.push_back(t);
    t = it->second.parent;
  }
  lx = x;
  ly = y;
  for (auto it = path.rbegin(); it != path.rend(); ++it) {
    const auto &node = scene.nodes.at(*it);
    const auto &p = node.props;
    if (p.kind == 9) continue;
    SkMatrix matrix = Scene::transform(p);
    SkMatrix inverse;
    if (!matrix.invert(&inverse)) return false;
    SkPoint point = inverse.mapPoint({lx, ly});
    lx = point.x();
    ly = point.y();
    if (p.kind == 5) {
      lx += p.horizontal ? node.offset : 0;
      ly += p.horizontal ? 0 : node.offset;
    }
  }
  return true;
}

fb_input makeInput(const Scene &scene, int tag, uint32_t phase, float x, float y, uint32_t flags) {
  fb_input input{};
  input.surface = 1;
  input.tag = tag;
  input.epoch = 1;
  input.generation = scene.nodes.at(tag).props.generation;
  input.time_ns = nowNs();
  input.phase = phase;
  input.pointer_flags = flags;
  input.surface_x = x;
  input.surface_y = y;
  float lx = x, ly = y;
  if (localPoint(scene, tag, x, y, lx, ly)) {
    input.local_x = lx;
    input.local_y = ly;
  } else {
    input.local_x = x;
    input.local_y = y;
  }
  return input;
}

void requestRedraw(UnikitHost *self) {
  if (self->callbacks.request_redraw) self->callbacks.request_redraw(self->callback_ctx);
}

void restartCaretBlink(UnikitHost *self) {
  if (!self || !self->host) return;
  auto &scene = self->host->scene;
  int tag = scene.activeInput;
  self->caretBlinkAt = tag ? Clock::now() + caretBlinkInterval : Clock::time_point::max();
  if (!scene.caretVisible) {
    scene.caretVisible = true;
    if (tag && scene.nodes.contains(tag)) scene.changed(tag);
    requestRedraw(self);
  }
}

void updateCaretBlink(UnikitHost *self, Clock::time_point now) {
  if (!self || !self->host) return;
  auto &scene = self->host->scene;
  if (!scene.activeInput || !scene.nodes.contains(scene.activeInput)) {
    self->caretBlinkAt = Clock::time_point::max();
    scene.caretVisible = true;
    return;
  }
  if (self->caretBlinkAt == Clock::time_point::max()) self->caretBlinkAt = now + caretBlinkInterval;
  if (now < self->caretBlinkAt) return;
  scene.caretVisible = !scene.caretVisible;
  self->caretBlinkAt = now + caretBlinkInterval;
  scene.changed(scene.activeInput);
  requestRedraw(self);
}

uint32_t firstCodepoint(std::string_view text) {
  unsigned char c = static_cast<unsigned char>(text.front());
  if (c < 0x80) return c;
  if ((c & 0xe0) == 0xc0 && text.size() >= 2)
    return ((c & 0x1f) << 6) | (static_cast<unsigned char>(text[1]) & 0x3f);
  if ((c & 0xf0) == 0xe0 && text.size() >= 3)
    return ((c & 0x0f) << 12) | ((static_cast<unsigned char>(text[1]) & 0x3f) << 6) |
           (static_cast<unsigned char>(text[2]) & 0x3f);
  if ((c & 0xf8) == 0xf0 && text.size() >= 4)
    return ((c & 0x07) << 18) | ((static_cast<unsigned char>(text[1]) & 0x3f) << 12) |
           ((static_cast<unsigned char>(text[2]) & 0x3f) << 6) | (static_cast<unsigned char>(text[3]) & 0x3f);
  return c;
}

int wordClass(std::string_view cluster) {
  uint32_t cp = firstCodepoint(cluster);
  if (cp >= 0x80) return 2;
  if (std::isalnum(static_cast<unsigned char>(cp)) || cp == '_') return 2;
  if (std::isspace(static_cast<unsigned char>(cp))) return 0;
  return 1;
}

std::pair<int, int> wordRange(const std::string &text, int offset) {
  std::vector<std::pair<int, int>> clusters;
  std::vector<int> classes;
  int units = 0;
  size_t pos = 0;
  while (pos < text.size()) {
    size_t step = unikit_grapheme_bytes(text.data() + pos, text.size() - pos, false);
    if (!step) break;
    std::string_view cluster = std::string_view(text).substr(pos, step);
    int unitsInCluster = 0;
    for (unsigned char c : cluster) if ((c & 0xc0) != 0x80) unitsInCluster += c >= 0xf0 ? 2 : 1;
    int next = units + unitsInCluster;
    clusters.push_back({units, next});
    classes.push_back(wordClass(std::string_view(text).substr(pos, step)));
    units = next;
    pos += step;
  }
  if (clusters.empty()) return {0, 0};
  size_t index = 0;
  while (index + 1 < clusters.size() && clusters[index].second <= offset) ++index;
  if (index >= clusters.size()) index = clusters.size() - 1;
  int cls = classes[index];
  size_t left = index, right = index;
  while (left > 0 && classes[left - 1] == cls) --left;
  while (right + 1 < clusters.size() && classes[right + 1] == cls) ++right;
  return {clusters[left].first, clusters[right].second};
}

std::optional<int> hitInputOffset(const Scene &scene, int tag, float x, float y) {
  if (!scene.nodes.contains(tag)) return {};
  const auto &p = scene.nodes.at(tag).props;
  if (p.kind != 6) return {};
  float lx = x, ly = y;
  if (!localPoint(scene, tag, x, y, lx, ly)) return {};
  lx = std::clamp(lx, 0.f, std::max(0.f, p.layout.width));
  ly = std::clamp(ly, 0.f, std::max(0.f, p.layout.height));
  return scene.inputOffsetAt(tag, lx, ly);
}

bool setInputSelection(UnikitHost *self, int tag, int anchor, int head, bool notify) {
  auto &scene = self->host->scene;
  auto it = scene.nodes.find(tag);
  if (it == scene.nodes.end()) return false;
  auto &node = it->second;
  int units = utf16Length(node.text);
  anchor = std::clamp(anchor, 0, units);
  head = std::clamp(head, 0, units);
  int start = std::min(anchor, head), end = std::max(anchor, head);
  bool caretAtStart = head < anchor;
  if (node.start == start && node.end == end && node.caretAtStart == caretAtStart) return false;
  node.start = start;
  node.end = end;
  node.caretAtStart = caretAtStart;
  scene.changed(tag);
  if (notify) self->host->edit(tag, 5, {}, start, end);
  return true;
}

void clickTextInput(UnikitHost *self, int tag, float x, float y, bool extend) {
  auto &scene = self->host->scene;
  if (!scene.nodes.contains(tag)) return;
  const auto &props = scene.nodes.at(tag).props;
  if (props.kind != 6 || props.input_limit == 0) return;
  focus(*self->host, tag);
  if (!scene.nodes.contains(tag)) return;
  auto offset = hitInputOffset(scene, tag, x, y);
  if (!offset) return;
  int head = *offset;
  if (!scene.nodes.at(tag).preedit.empty()) preedit(*self->host, {});
  if (!scene.nodes.contains(tag)) return;
  int units = utf16Length(scene.nodes.at(tag).text);
  head = std::clamp(head, 0, units);
  auto now = Clock::now();
  bool same = self->lastClickTag == tag && self->lastClickAt != Clock::time_point::min() &&
              now - self->lastClickAt <= std::chrono::milliseconds(400) &&
              std::hypot(x - self->lastClickX, y - self->lastClickY) <= 6.f;
  self->clickCount = same ? std::min(self->clickCount + 1, 3) : 1;
  self->lastClickTag = tag;
  self->lastClickAt = now;
  self->lastClickX = x;
  self->lastClickY = y;
  int anchor = extend ? (scene.nodes.at(tag).caretAtStart ? scene.nodes.at(tag).end : scene.nodes.at(tag).start)
                      : head;
  bool multiClick = !extend && self->clickCount >= 2;
  if (!extend && self->clickCount == 2) {
    auto [wordStart, wordEnd] = wordRange(scene.nodes.at(tag).text, head);
    anchor = wordStart;
    head = wordEnd;
  } else if (!extend && self->clickCount >= 3) {
    anchor = 0;
    head = units;
    self->clickCount = 0;
  }
  setInputSelection(self, tag, anchor, head, true);
  self->draggingInput = multiClick ? 0 : tag;
  self->dragAnchor = anchor;
  restartCaretBlink(self);
  requestRedraw(self);
}

void dragTextInput(UnikitHost *self, float x, float y) {
  int tag = self->draggingInput;
  if (!tag) return;
  auto &scene = self->host->scene;
  if (!scene.nodes.contains(tag)) {
    self->draggingInput = 0;
    return;
  }
  auto offset = hitInputOffset(scene, tag, x, y);
  if (!offset) return;
  if (!scene.nodes.at(tag).preedit.empty()) preedit(*self->host, {});
  setInputSelection(self, tag, self->dragAnchor, *offset, true);
  restartCaretBlink(self);
}

std::string lowerAscii(std::string value) {
  std::transform(value.begin(), value.end(), value.begin(), [](unsigned char c) { return char(std::tolower(c)); });
  return value;
}

bool accessVisible(const Scene &scene, int tag) {
  auto it = scene.nodes.find(tag);
  if (it == scene.nodes.end()) return false;
  if (tag == 1) return true;
  const auto &p = it->second.props;
  return p.kind == 3 || (p.opacity > 0.f && p.screen_hidden == 0 && (p.accessibility & 1) == 0);
}

bool isModalNode(const fb_mutation &p) {
  return p.kind == 9 || (p.view_flags & 2u) != 0;
}

int modalOwner(const Scene &scene, int tag) {
  for (int current = tag; current != 1;) {
    auto it = scene.nodes.find(current);
    if (it == scene.nodes.end()) return 0;
    if (isModalNode(it->second.props)) return current;
    current = it->second.parent;
    if (!current) return 0;
  }
  return 0;
}

int topModal(const Scene &scene) {
  int top = 0;
  std::vector<int> stack{1};
  while (!stack.empty()) {
    int tag = stack.back();
    stack.pop_back();
    auto it = scene.nodes.find(tag);
    if (it == scene.nodes.end()) continue;
    const auto &p = it->second.props;
    if (tag != 1 && p.screen_hidden == 0 && p.opacity > 0.f &&
        ((p.kind == 9 && (p.overlay_flags & 1)) || (p.view_flags & 2u)))
      top = tag;
    for (auto child = it->second.children.rbegin(); child != it->second.children.rend(); ++child)
      stack.push_back(*child);
  }
  return top;
}

bool inActiveOverlay(const Scene &scene, int tag) {
  int top = topModal(scene);
  if (tag == 1) return top == 0;
  if (tag == top) return true;
  int owner = modalOwner(scene, tag);
  return top ? owner == top : owner == 0;
}

bool canFocusTag(const Scene &scene, int tag) {
  auto it = scene.nodes.find(tag);
  if (it == scene.nodes.end()) return false;
  const auto &p = it->second.props;
  if (p.layout.width <= 0 || p.layout.height <= 0 || p.pointer_events == 2) return false;
  bool accepts = p.kind == 6 ? p.input_limit > 0 : ((p.kind == 1 || p.kind == 5) && p.tab_stop == 1);
  if (!accepts || !inActiveOverlay(scene, tag)) return false;
  for (int current = tag; current != 1;) {
    auto cit = scene.nodes.find(current);
    if (cit == scene.nodes.end()) return false;
    const auto &cp = cit->second.props;
    if (isModalNode(cp)) return true;
    if (cp.screen_hidden != 0 || cp.opacity == 0.f || cp.pointer_events == 1 ||
        (current != tag && cp.pointer_events == 3))
      return false;
    current = cit->second.parent;
    if (!current) return false;
  }
  return true;
}

std::string accessRole(const Scene &scene, int tag) {
  const auto &node = scene.nodes.at(tag);
  const auto &p = node.props;
  if (p.kind == 6) {
    switch (p.input_flags & 3) {
    case 1: return "MultilineTextInput";
    case 2: return "PasswordInput";
    default: return "TextInput";
    }
  }
  auto role = lowerAscii(node.role);
  if (role == "button" || role == "imagebutton" || role == "togglebutton") return "Button";
  if (role == "checkbox") return "CheckBox";
  if (role == "radio") return "RadioButton";
  if (role == "switch") return "Switch";
  if (role == "slider" || role == "adjustable") return "Slider";
  if (role == "link") return "Link";
  if (role == "listitem") return "ListItem";
  if (role == "list") return "List";
  if (role == "img" || role == "image") return "Image";
  if (role == "heading" || role == "header") return "Heading";
  if (role == "menu") return "Menu";
  if (role == "menuitem") return "MenuItem";
  if (role == "progressbar") return "ProgressIndicator";
  if (role == "dialog") return "Dialog";
  if (role == "tab") return "Tab";
  if (role == "tablist") return "TabList";
  if (role == "alert") return "Alert";
  switch (p.kind) {
  case 2: return "Label";
  case 3: return "Window";
  case 4: return "Image";
  case 5: return "ScrollView";
  case 7: return "ProgressIndicator";
  case 9: return "Dialog";
  default: break;
  }
  if (p.tab_stop == 1) return "Button";
  if ((p.accessibility & 2) != 0 || !node.label.empty()) return "Group";
  return "GenericContainer";
}

std::string accessName(const Scene &scene, int tag) {
  if (!accessVisible(scene, tag)) return {};
  auto it = scene.nodes.find(tag);
  if (it == scene.nodes.end()) return {};
  const auto &node = it->second;
  if (!node.label.empty()) return node.label;
  if (node.props.kind == 2) return node.text;
  std::string joined;
  for (int child : node.children) {
    auto name = accessName(scene, child);
    if (name.empty()) continue;
    if (!joined.empty()) joined += ' ';
    joined += name;
  }
  return joined;
}

std::string accessLabel(const Scene &scene, int tag, const std::string &role) {
  const auto &node = scene.nodes.at(tag);
  const auto &p = node.props;
  if (role == "Window") return "UniKit Engine";
  if (role == "Label") return {};
  if (!node.label.empty() || p.kind == 2 || p.tab_stop == 1 || (p.accessibility & 2) != 0)
    return accessName(scene, tag);
  return {};
}

std::string accessValue(const Scene &scene, int tag, const std::string &role) {
  const auto &node = scene.nodes.at(tag);
  const auto &p = node.props;
  if (role == "Label") return accessName(scene, tag);
  if (p.kind == 6) {
    if (role != "PasswordInput") return node.text;
    std::string bullets;
    size_t pos = 0;
    while (pos < node.text.size()) {
      size_t step = unikit_grapheme_bytes(node.text.data() + pos, node.text.size() - pos, false);
      if (!step) break;
      bullets += "\xe2\x80\xa2";
      pos += step;
    }
    return bullets;
  }
  return node.value;
}

struct AccessRect {
  float x = 0, y = 0, width = 0, height = 0;
};

std::optional<AccessRect> accessBoundsAt(const Scene &scene, int tag, float viewScale) {
  std::vector<int> path;
  for (int current = tag; current != 1;) {
    auto it = scene.nodes.find(current);
    if (it == scene.nodes.end()) return {};
    path.push_back(current);
    current = it->second.parent;
    if (!current) return {};
  }
  auto root = scene.nodes.find(1);
  if (root == scene.nodes.end()) return {};
  SkMatrix matrix = SkMatrix::Scale(viewScale, viewScale);
  auto apply = [&](int t, bool includeScroll) {
    const auto &node = scene.nodes.at(t);
    const auto &p = node.props;
    if (p.kind != 9) matrix.preConcat(Scene::transform(p));
    if (includeScroll && p.kind == 5)
      matrix.preTranslate(p.horizontal ? -node.offset : 0, p.horizontal ? 0 : -node.offset);
  };
  apply(1, tag != 1);
  for (auto it = path.rbegin(); it != path.rend(); ++it) apply(*it, *it != tag);
  const auto &l = scene.nodes.at(tag).props.layout;
  auto rect = matrix.mapRect(SkRect::MakeWH(l.width, l.height));
  if (!rect.isFinite()) return {};
  return AccessRect{rect.left(), rect.top(), rect.width(), rect.height()};
}

void appendJsonString(std::string &out, std::string_view value) {
  out += '"';
  for (unsigned char c : value) {
    switch (c) {
    case '"': out += "\\\""; break;
    case '\\': out += "\\\\"; break;
    case '\b': out += "\\b"; break;
    case '\f': out += "\\f"; break;
    case '\n': out += "\\n"; break;
    case '\r': out += "\\r"; break;
    case '\t': out += "\\t"; break;
    default:
      if (c < 0x20) {
        char buffer[8];
        std::snprintf(buffer, sizeof(buffer), "\\u%04x", unsigned(c));
        out += buffer;
      } else {
        out.push_back(static_cast<char>(c));
      }
      break;
    }
  }
  out += '"';
}

void appendJsonNumber(std::string &out, double value) {
  if (!std::isfinite(value)) {
    out += '0';
    return;
  }
  char buffer[48];
  auto result = std::to_chars(buffer, buffer + sizeof(buffer), value, std::chars_format::general, 6);
  if (result.ec == std::errc{}) out.append(buffer, result.ptr);
  else out += '0';
}

void collectAccessNode(const Scene &scene, int tag, SkMatrix parent, int top, std::string &nodesJson, bool &first) {
  auto it = scene.nodes.find(tag);
  if (it == scene.nodes.end()) return;
  const auto &node = it->second;
  const auto &p = node.props;
  SkMatrix matrix = parent;
  if (p.kind != 9) matrix.preConcat(Scene::transform(p));
  auto rect = matrix.mapRect(SkRect::MakeWH(p.layout.width, p.layout.height));
  if (!rect.isFinite()) rect = SkRect::MakeEmpty();
  std::vector<int> children;
  if (tag == 1 && top) {
    if (accessVisible(scene, top)) children.push_back(top);
  } else {
    for (int child : node.children) {
      auto cit = scene.nodes.find(child);
      if (cit == scene.nodes.end() || !accessVisible(scene, child)) continue;
      if (isModalNode(cit->second.props) && !(tag == 1 && top == child)) continue;
      children.push_back(child);
    }
  }
  SkMatrix childMatrix = matrix;
  if (p.kind == 5)
    childMatrix.preTranslate(p.horizontal ? -node.offset : 0, p.horizontal ? 0 : -node.offset);
  for (int child : children) collectAccessNode(scene, child, childMatrix, top, nodesJson, first);
  auto role = accessRole(scene, tag);
  auto label = accessLabel(scene, tag, role);
  auto value = accessValue(scene, tag, role);
  bool enabled = (p.accessibility & 4) == 0;
  bool focusable = enabled && canFocusTag(scene, tag);
  bool clickable = enabled && p.kind == 1 && canFocusTag(scene, tag);
  if (!first) nodesJson += ',';
  first = false;
  nodesJson += "{\"id\":";
  nodesJson += std::to_string(tag);
  nodesJson += ",\"tag\":";
  nodesJson += std::to_string(tag);
  nodesJson += ",\"role\":";
  appendJsonString(nodesJson, role);
  nodesJson += ",\"name\":";
  appendJsonString(nodesJson, label);
  nodesJson += ",\"value\":";
  appendJsonString(nodesJson, value);
  nodesJson += ",\"bounds\":[";
  appendJsonNumber(nodesJson, rect.left());
  nodesJson += ',';
  appendJsonNumber(nodesJson, rect.top());
  nodesJson += ',';
  appendJsonNumber(nodesJson, rect.width());
  nodesJson += ',';
  appendJsonNumber(nodesJson, rect.height());
  nodesJson += "],\"children\":[";
  for (size_t i = 0; i < children.size(); ++i) {
    if (i) nodesJson += ',';
    nodesJson += std::to_string(children[i]);
  }
  nodesJson += "],\"disabled\":";
  nodesJson += enabled ? "false" : "true";
  nodesJson += ",\"busy\":";
  nodesJson += (p.accessibility & 8) ? "true" : "false";
  if (p.accessibility & 48) {
    nodesJson += ",\"selected\":";
    nodesJson += (p.accessibility & 32) ? "true" : "false";
  }
  if (p.accessibility & 192) {
    nodesJson += ",\"expanded\":";
    nodesJson += (p.accessibility & 128) ? "true" : "false";
  }
  unsigned toggled = p.accessibility >> 8;
  if (toggled >= 1 && toggled <= 3) {
    nodesJson += ",\"toggled\":";
    nodesJson += toggled == 1 ? "false" : toggled == 2 ? "true" : "\"mixed\"";
  }
  nodesJson += ",\"focusable\":";
  nodesJson += focusable ? "true" : "false";
  nodesJson += ",\"clickable\":";
  nodesJson += clickable ? "true" : "false";
  if (p.kind == 6 && p.input_limit == 0) nodesJson += ",\"readOnly\":true";
  if (p.kind == 6 && !node.placeholder.empty()) {
    nodesJson += ",\"placeholder\":";
    appendJsonString(nodesJson, node.placeholder);
  }
  nodesJson += ",\"live\":";
  if (p.view_flags & 8u) nodesJson += "\"assertive\"";
  else if ((p.view_flags & 4u) || role == "Alert") nodesJson += "\"polite\"";
  else nodesJson += "false";
  nodesJson += '}';
}

void updateCursor(UnikitHost *self, float x, float y) {
  if (!self->callbacks.set_cursor || !self->host) return;
  uint32_t cursor = 0;
  if (self->host->draggingScroll()) cursor = 12;
  else {
    auto hit = self->host->scene.hit(x, y);
    cursor = hit ? self->host->scene.cursorAt(x, y) : 0;
  }
  if (cursor != self->cursor) {
    self->cursor = cursor;
    self->callbacks.set_cursor(self->callback_ctx, cursor);
  }
}

void hoverMove(UnikitHost *self, float x, float y) {
  if (!self->host) return;
  auto &scene = self->host->scene;
  auto hit = scene.hit(x, y);
  int next = (hit && hit->tag > 1) ? hit->tag : 0;
  if (next > 1 && scene.nodes.contains(next)) {
    self->hoverTag = next;
    fb_input input = makeInput(scene, next, 7, x, y, 0);
    self->host->dispatchInput(input);
  } else {
    int old = std::exchange(self->hoverTag, 0);
    if (old > 1 && scene.nodes.contains(old)) {
      fb_input input = makeInput(scene, old, 8, x, y, 0);
      self->host->dispatchInput(input);
    }
  }
  updateCursor(self, x, y);
}

bool sceneHasSpinner(const Scene &scene) {
  for (const auto &[tag, node] : scene.nodes) {
    if (node.props.screen_hidden) continue;
    if (node.props.kind == 7 && node.props.style.text_rgba) return true;
    if (node.props.kind == 14 && (node.refreshing || node.pullDistance > 0)) return true;
  }
  return false;
}
}

namespace {
void scheduleFrame(UnikitHost *self, double ms, bool animation) {
  if (!std::isfinite(ms)) {
    self->deadline = Clock::time_point::max();
    return;
  }
  auto now = Clock::now();
  if (animation && !self->uncapped && self->frameInterval.count() > 0 && ms <= 1.0) {
    auto next = self->lastFrame == Clock::time_point::min() ? now : self->lastFrame + self->frameInterval;
    self->deadline = std::max(now, next);
    if (self->deadline <= now && self->callbacks.wake) self->callbacks.wake(self->callback_ctx);
    return;
  }
  auto clamped = std::clamp(std::ceil(ms), 0.0, 2147483647.0);
  self->deadline = now + std::chrono::milliseconds(int64_t(clamped));
  if (clamped <= 0 && self->callbacks.wake) self->callbacks.wake(self->callback_ctx);
}

void setFatalError(UnikitHost *self, const std::string &title, const std::string &message,
                   const std::string &stack) {
  self->fatalTitle = title;
  self->fatalMessage = message;
  self->fatalStack = stack;
  std::string combined = title;
  if (!message.empty()) {
    if (!combined.empty()) combined += '\n';
    combined += message;
  }
  if (!stack.empty()) {
    if (!combined.empty()) combined += '\n';
    combined += stack;
  }
  self->fatalError = std::move(combined);
  if (self->host) self->host->scene.dirty = true;
  if (self->callbacks.request_redraw) self->callbacks.request_redraw(self->callback_ctx);
}

void setFatalFromException(UnikitHost *self, const std::exception &error) {
  if (auto *js = dynamic_cast<const jsi::JSError *>(&error))
    setFatalError(self, "JavaScript Error", js->getMessage(), js->getStack());
  else
    setFatalError(self, "JavaScript Error", error.what(), "");
}

std::unique_ptr<Host> createHost(UnikitHost *self) {
  auto config = hermes::vm::RuntimeConfig::Builder().withMicrotaskQueue(true).build();
  auto rt = facebook::hermes::makeHermesRuntime(config);
  installNumberFormat(*rt);
  rt->global().setProperty(*rt, "__unikitScheduleFrame", jsi::Function::createFromHostFunction(
      *rt, jsi::PropNameID::forAscii(*rt, "__unikitScheduleFrame"), 2,
      [self](auto &, const auto &, const jsi::Value *args, size_t count) {
        double ms = count && args[0].isNumber() ? args[0].getNumber() : INFINITY;
        bool animation = count > 1 && args[1].isBool() && args[1].getBool();
        scheduleFrame(self, ms, animation);
        return jsi::Value::undefined();
      }));
  struct utsname os{};
  uname(&os);
  rt->global().setProperty(*rt, "__unikitOSVersion", jsi::String::createFromUtf8(*rt, os.release));
  rt->global().setProperty(*rt, "__unikitSystemName", "Linux");
  rt->global().setProperty(*rt, "__unikitDark", self->dark);
  {
    jsi::Object win(*rt);
    win.setProperty(*rt, "setTitle", jsi::Function::createFromHostFunction(
        *rt, jsi::PropNameID::forAscii(*rt, "setTitle"), 1,
        [self](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) {
          if (count >= 1 && args[0].isString() && self->callbacks.set_title) {
            auto text = args[0].asString(runtime).utf8(runtime);
            self->callbacks.set_title(self->callback_ctx, text.data(), text.size());
          }
          return jsi::Value::undefined();
        }));
    win.setProperty(*rt, "setFullscreen", jsi::Function::createFromHostFunction(
        *rt, jsi::PropNameID::forAscii(*rt, "setFullscreen"), 1,
        [self](jsi::Runtime &, const jsi::Value &, const jsi::Value *args, size_t count) {
          if (count >= 1 && args[0].isBool() && self->callbacks.set_fullscreen) {
            self->callbacks.set_fullscreen(self->callback_ctx, args[0].getBool());
          }
          return jsi::Value::undefined();
        }));
    win.setProperty(*rt, "setAlwaysOnTop", jsi::Function::createFromHostFunction(
        *rt, jsi::PropNameID::forAscii(*rt, "setAlwaysOnTop"), 1,
        [self](jsi::Runtime &, const jsi::Value &, const jsi::Value *args, size_t count) {
          if (count >= 1 && args[0].isBool() && self->callbacks.set_always_on_top) {
            self->callbacks.set_always_on_top(self->callback_ctx, args[0].getBool());
          }
          return jsi::Value::undefined();
        }));
    win.setProperty(*rt, "setDecorated", jsi::Function::createFromHostFunction(
        *rt, jsi::PropNameID::forAscii(*rt, "setDecorated"), 1,
        [self](jsi::Runtime &, const jsi::Value &, const jsi::Value *args, size_t count) {
          if (count >= 1 && args[0].isBool() && self->callbacks.set_decorated) {
            self->callbacks.set_decorated(self->callback_ctx, args[0].getBool());
          }
          return jsi::Value::undefined();
        }));
    win.setProperty(*rt, "setVisible", jsi::Function::createFromHostFunction(
        *rt, jsi::PropNameID::forAscii(*rt, "setVisible"), 1,
        [self](jsi::Runtime &, const jsi::Value &, const jsi::Value *args, size_t count) {
          if (count >= 1 && args[0].isBool() && self->callbacks.set_visible) {
            self->callbacks.set_visible(self->callback_ctx, args[0].getBool());
          }
          return jsi::Value::undefined();
        }));
    win.setProperty(*rt, "setSize", jsi::Function::createFromHostFunction(
        *rt, jsi::PropNameID::forAscii(*rt, "setSize"), 2,
        [self](jsi::Runtime &, const jsi::Value &, const jsi::Value *args, size_t count) {
          if (count >= 2 && args[0].isNumber() && args[1].isNumber() && self->callbacks.set_size) {
            double w = args[0].getNumber(), h = args[1].getNumber();
            if (std::isfinite(w) && std::isfinite(h) && w >= 100 && h >= 100 && w <= 16384 && h <= 16384) {
              self->callbacks.set_size(self->callback_ctx, uint32_t(w), uint32_t(h));
            }
          }
          return jsi::Value::undefined();
        }));
    win.setProperty(*rt, "focus", jsi::Function::createFromHostFunction(
        *rt, jsi::PropNameID::forAscii(*rt, "focus"), 0,
        [self](jsi::Runtime &, const jsi::Value &, const jsi::Value *, size_t) {
          if (self->callbacks.focus_window) self->callbacks.focus_window(self->callback_ctx);
          return jsi::Value::undefined();
        }));
    rt->global().setProperty(*rt, "__unikitWindow", std::move(win));
  }
  std::filesystem::path dir(self->bundleDir);
  std::string init = (dir / "init.js").string();
  std::string bundle = (dir / "app.bundle.js").string();
  Host::Install install = [](jsi::Runtime &runtime, std::shared_ptr<CallInvoker> queue,
                             const std::string &assets) -> std::function<void()> {
    auto shutdown = installNetwork(runtime, queue, assets);
    unikit_bridge::installUnikitJSIWithInvoker(runtime, std::move(queue));
    return [shutdown] {
      shutdown();
      unikit_bridge::invalidateUnikitJSI();
    };
  };
  auto frame = [self] { requestRedraw(self); };
  auto work = [self] {
    if (self->callbacks.wake) self->callbacks.wake(self->callback_ctx);
  };
  auto imageRequest = [self](uint64_t id, const std::string &uri) {
    if (self->callbacks.request_image)
      self->callbacks.request_image(self->callback_ctx, id, uri.data(), uri.size());
  };
  auto fatal = [self](const std::string &title, const std::string &message, const std::string &stack) {
    setFatalError(self, title, message, stack);
  };
  return std::make_unique<Host>(std::move(rt), init.c_str(), bundle.c_str(), self->app.c_str(), self->logicalWidth,
                                self->logicalHeight, self->logicalScale, self->storagePath, "active", std::nullopt,
                                frame, work, install, imageRequest, fatal);
}
}

bool unikitIsLiveSurfaceUri(std::string_view uri) {
  return uri.starts_with(kLiveSurfacePrefix) && validSurfaceName(uri.substr(kLiveSurfacePrefix.size()));
}

sk_sp<SkImage> unikitSurfaceImage(std::string_view uri) {
  if (!unikitIsLiveSurfaceUri(uri)) return nullptr;
  auto key = std::string(uri.substr(kLiveSurfacePrefix.size()));
  std::lock_guard lock(g_surfaceMutex);
  auto it = g_liveSurfaces.find(key);
  return it == g_liveSurfaces.end() ? nullptr : it->second.image;
}

uint64_t unikitSurfaceRevision(std::string_view uri) {
  if (!unikitIsLiveSurfaceUri(uri)) return 0;
  auto key = std::string(uri.substr(kLiveSurfacePrefix.size()));
  std::lock_guard lock(g_surfaceMutex);
  auto it = g_liveSurfaces.find(key);
  return it == g_liveSurfaces.end() ? 0 : it->second.revision;
}

DecodedImage Scene::decode(const std::string &uri) const {
  if (auto it = imageCache.find(uri); it != imageCache.end()) {
    DecodedImage decoded{it->second, nullptr};
    if (auto ait = imageAnimations.find(uri); ait != imageAnimations.end()) decoded.animation = ait->second;
    return decoded;
  }
  std::string bytes;
  std::string_view expected;
  if (uri.starts_with("data:")) {
    auto marker = uri.find(";base64,");
    if (marker == std::string::npos) return {};
    auto mime = uri.substr(5, marker - 5);
    if (mime != "image/png" && mime != "image/jpeg" && mime != "image/webp" && mime != "image/gif")
      return {};
    expected = mime;
    auto payload = std::string_view(uri).substr(marker + 8);
    if (payload.size() > maxImageBytes / 3 * 4 + 8) return {};
    if (!decodeBase64(payload, bytes)) return {};
  } else if (uri.starts_with("file:///assets/")) {
    if (assetRoot.empty()) return {};
    namespace fs = std::filesystem;
    fs::path root(assetRoot);
    auto relative = uri.substr(std::strlen("file:///assets/"));
    if (relative.empty() || relative.find('\0') != std::string::npos) return {};
    fs::path path = root / relative;
    for (const auto &part : fs::path(relative)) if (part == ".." || part == ".") return {};
    std::error_code error;
    auto canonical = fs::canonical(path, error);
    auto canonicalRoot = fs::canonical(root, error);
    if (error || canonicalRoot.empty()) return {};
    auto rootText = canonicalRoot.native();
    auto pathText = canonical.native();
    if (pathText.size() <= rootText.size() || pathText.compare(0, rootText.size(), rootText) != 0 ||
        (rootText.back() != '/' && pathText[rootText.size()] != '/'))
      return {};
    auto extension = canonical.extension().string();
    std::transform(extension.begin(), extension.end(), extension.begin(),
                   [](unsigned char c) { return char(std::tolower(c)); });
    if (!extension.empty() && extension.front() == '.') extension.erase(extension.begin());
    if (extension == "png") expected = "image/png";
    else if (extension == "jpg" || extension == "jpeg") expected = "image/jpeg";
    else if (extension == "webp") expected = "image/webp";
    else if (extension == "gif") expected = "image/gif";
    else return {};
    if (!readImageFile(canonical, bytes)) return {};
  } else {
    return {};
  }
  auto starts = [&](std::initializer_list<unsigned char> prefix) {
    if (bytes.size() < prefix.size()) return false;
    size_t i = 0;
    for (unsigned char c : prefix) if (static_cast<unsigned char>(bytes[i++]) != c) return false;
    return true;
  };
  if (expected == "image/png" && !starts({0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a})) return {};
  if (expected == "image/jpeg" && !starts({0xff, 0xd8, 0xff})) return {};
  if (expected == "image/webp" && !(starts({'R', 'I', 'F', 'F'}) && bytes.size() >= 12 &&
                                   std::memcmp(bytes.data() + 8, "WEBP", 4) == 0)) return {};
  if (expected == "image/gif" && !(starts({'G', 'I', 'F', '8'}) && bytes.size() >= 6 &&
                                  (bytes[4] == '7' || bytes[4] == '9') && bytes[5] == 'a')) return {};
  auto decoded = decodeBytes(reinterpret_cast<const uint8_t *>(bytes.data()), bytes.size());
  if (!decoded.image) return {};
  if (imageCache.size() >= 128) {
    imageCache.clear();
    imageAnimations.clear();
  }
  imageCache.emplace(uri, decoded.image);
  if (decoded.animation) imageAnimations.emplace(uri, decoded.animation);
  return decoded;
}

std::shared_ptr<RemoteImage> Scene::request(const ImageFetch &source) {
  if (!allowedRemote(source.uri)) return {};
  auto key = encodeImageFetch(source);
  auto &slot = downloads[key];
  if (auto existing = slot.lock(); existing && (!existing->done || existing->pixels)) return existing;
  auto image = std::make_shared<RemoteImage>();
  image->request = source;
  auto transfer = std::make_shared<RemoteImage::Transfer>();
  transfer->id = ++nextTransfer;
  transfer->uri = source.uri;
  image->transfer = transfer;
  slot = image;
  transfers[transfer->id] = image;
  if (imageRequest) imageRequest(transfer->id, key);
  return image;
}

void Scene::pollDownloads() {
  std::erase_if(downloads, [](const auto &entry) { return entry.second.expired(); });
  std::erase_if(transfers, [](const auto &entry) { return entry.second.expired(); });
}

extern "C" {

UnikitHost *unikit_host_create(const char *app, const char *bundle_dir, const char *storage_path,
                               float width, float height, float scale, bool dark,
                               const UnikitHostCallbacks *callbacks, void *callback_ctx) {
  try {
    if (!app || !bundle_dir) return nullptr;
    ReactNativeFeatureFlags::override(std::make_unique<DesktopFlags>());
    auto self = std::make_unique<UnikitHost>();
    if (callbacks) self->callbacks = *callbacks;
    self->callback_ctx = callback_ctx;
    self->app = app;
    self->bundleDir = bundle_dir;
    self->storagePath = storage_path ? storage_path : "";
    self->logicalWidth = width;
    self->logicalHeight = height;
    self->logicalScale = scale;
    self->dark = dark;
    self->host = createHost(self.get());
    if (!self->host) return nullptr;
    if (!self->fatalError.empty()) self->host->scene.dirty = true;
    const char *uncap = std::getenv("UNIKIT_UNCAP_FPS");
    self->uncapped = uncap && std::string_view(uncap) == "1";
    self->vulkan = skiaVulkanCreate();
    registerSurfaceHost(self.get());
    return self.release();
  } catch (const std::exception &error) {
    std::fprintf(stderr, "unikit-skia: %s\n", error.what());
    return nullptr;
  } catch (...) {
    return nullptr;
  }
}

void unikit_host_destroy(UnikitHost *host) {
  if (!host) return;
  unregisterSurfaceHost(host);
  if (host->vulkan) skiaVulkanDetachSurface(host->vulkan);
  try {
    if (host->host) host->host->stop();
  } catch (...) {
  }
  host->host.reset();
  host->compositor = Compositor{};
  host->surface.reset();
  if (host->vulkan) {
    skiaVulkanDestroy(host->vulkan);
    host->vulkan = nullptr;
  }
  delete host;
}

bool unikit_host_reload(UnikitHost *host) {
  if (!host) return false;
  try {
    if (host->host) {
      try {
        host->host->stop();
      } catch (...) {
      }
      host->host.reset();
    }
    host->fatalError.clear();
    host->fatalTitle.clear();
    host->fatalMessage.clear();
    host->fatalStack.clear();
    host->compositor = Compositor{};
    host->surface.reset();
    host->surfaceWidth = host->surfaceHeight = 0;
    host->gpuSurface = false;
    host->rendered = false;
    host->hoverTag = 0;
    host->pressedTag = 0;
    host->pressedFlags = 0;
    host->pointerDown = false;
    host->draggingInput = 0;
    host->dragAnchor = 0;
    host->draggingText = 0;
    host->textDragAnchor = 0;
    host->history.clear();
    host->lastClickTag = 0;
    host->clickCount = 0;
    host->lastClickAt = Clock::time_point::min();
    host->caretBlinkAt = Clock::time_point::max();
    host->blinkInput = 0;
    host->deadline = Clock::time_point::max();
    host->frameDeadline = Clock::time_point::max();
    host->accessibilitySceneRevision = UINT64_MAX;
    ++host->accessibilityRevision;
    host->host = createHost(host);
    if (!host->host) return false;
    if (!host->fatalError.empty()) host->host->scene.dirty = true;
    syncFocus(host);
    requestRedraw(host);
    return true;
  } catch (const std::exception &error) {
    std::fprintf(stderr, "unikit-skia: %s\n", error.what());
    return false;
  }
}

void unikit_host_drain(UnikitHost *host) {
  if (!host || !host->host || host->host->failed) return;
  try {
    host->host->drainPendingTasks();
    syncFocus(host);
  } catch (const std::exception &error) {
    if (host->host) host->host->failed = true;
    setFatalFromException(host, error);
    std::fprintf(stderr, "unikit-skia: %s\n", error.what());
  }
}

void unikit_host_tick(UnikitHost *host) {
  if (!host || !host->host || host->host->failed) return;
  try {
    host->lastFrame = Clock::now();
    host->host->tick();
    host->host->scene.advanceAnimations();
    syncFocus(host);
    host->host->drainPendingTasks();
    syncFocus(host);
    auto now = Clock::now();
    updateCaretBlink(host, now);
    if (host->host->scene.expireScrollFlashes(now)) requestRedraw(host);
    if (sceneHasSpinner(host->host->scene)) host->host->scene.dirty = true;
    auto step = host->uncapped ? std::chrono::microseconds(0) : host->frameInterval;
    host->frameDeadline = host->lastFrame + step;
  } catch (const std::exception &error) {
    if (host->host) host->host->failed = true;
    setFatalFromException(host, error);
    std::fprintf(stderr, "unikit-skia: %s\n", error.what());
  }
}

int64_t unikit_host_next_deadline_ms(const UnikitHost *host) {
  if (!host) return -1;
  if (host->host && host->host->failed) return -1;
  int64_t result = -1;
  auto merge = [&](Clock::time_point when) {
    if (when == Clock::time_point::max()) return;
    auto now = Clock::now();
    int64_t value = when <= now ? 0 : std::chrono::ceil<std::chrono::milliseconds>(when - now).count();
    if (result < 0 || value < result) result = value;
  };
  merge(host->deadline);
  bool continuous = false;
  if (host->host) {
    continuous = host->host->moving() || host->host->scene.animating() || sceneHasSpinner(host->host->scene) || host->host->scene.imageFading();
    merge(host->host->scene.nextFlashDeadline());
    if (host->host->scene.activeInput && host->host->scene.nodes.contains(host->host->scene.activeInput))
      merge(host->caretBlinkAt);
  }
  if (continuous) {
    if (host->frameDeadline == Clock::time_point::max()) {
      if (result < 0 || result > 0) result = 0;
    } else {
      merge(host->frameDeadline);
    }
  } else {
    host->frameDeadline = Clock::time_point::max();
  }
  return result;
}

void unikit_host_set_refresh_rate(UnikitHost *host, uint32_t millihertz) {
  if (!host) return;
  if (millihertz >= 24000 && millihertz <= 480000) {
    host->frameInterval = std::chrono::microseconds(1000000000ull / millihertz);
  } else {
    host->frameInterval = std::chrono::microseconds(16667);
  }
}

void unikit_host_resize(UnikitHost *host, float width, float height, float scale) {
  if (!host) return;
  host->logicalWidth = width;
  host->logicalHeight = height;
  host->logicalScale = scale;
  if (!host->host) return;
  try {
    if (!host->host->failed) host->host->resize(width, height, scale);
    host->host->scene.scale = scale;
    host->host->scene.dirty = true;
    requestRedraw(host);
  } catch (const std::exception &error) {
    std::fprintf(stderr, "unikit-skia: %s\n", error.what());
  }
}

void clickSelectableText(UnikitHost *self, int tag, float x, float y, bool extend) {
  auto &scene = self->host->scene;
  auto it = scene.nodes.find(tag);
  if (it == scene.nodes.end() || it->second.props.kind != 2 || !it->second.props.selectable) return;
  float lx = x, ly = y;
  if (!localPoint(scene, tag, x, y, lx, ly)) return;
  auto offset = scene.textOffsetAt(tag, lx, ly);
  if (!offset) return;
  int head = *offset;
  auto now = Clock::now();
  bool same = self->lastClickTag == tag && self->lastClickAt != Clock::time_point::min() &&
              now - self->lastClickAt <= std::chrono::milliseconds(400) &&
              std::hypot(x - self->lastClickX, y - self->lastClickY) <= 6.f;
  self->clickCount = same ? std::min(self->clickCount + 1, 3) : 1;
  self->lastClickTag = tag;
  self->lastClickAt = now;
  self->lastClickX = x;
  self->lastClickY = y;
  int old = scene.selectionTag;
  int anchor = (extend && old == tag) ? scene.selectionAnchor : head;
  bool multiClick = !extend && self->clickCount >= 2;
  if (!extend && self->clickCount == 2) {
    auto [ws, we] = wordRange(it->second.text, head);
    anchor = ws;
    head = we;
  } else if (!extend && self->clickCount >= 3) {
    anchor = 0;
    head = utf16Length(it->second.text);
    self->clickCount = 0;
  }
  scene.selectionTag = tag;
  scene.selectionAnchor = anchor;
  scene.selectionFocus = head;
  if (old && old != tag && scene.nodes.contains(old)) scene.changed(old);
  scene.changed(tag);
  self->draggingText = multiClick ? 0 : tag;
  self->textDragAnchor = anchor;
  requestRedraw(self);
}

void dragSelectableText(UnikitHost *self, float x, float y) {
  int tag = self->draggingText;
  if (!tag) return;
  auto &scene = self->host->scene;
  auto it = scene.nodes.find(tag);
  if (it == scene.nodes.end() || it->second.props.kind != 2 || !it->second.props.selectable) {
    self->draggingText = 0;
    return;
  }
  float lx = x, ly = y;
  if (!localPoint(scene, tag, x, y, lx, ly)) return;
  auto offset = scene.textOffsetAt(tag, lx, ly);
  if (!offset) return;
  if (scene.selectionTag != tag || scene.selectionFocus != *offset) {
    scene.selectionTag = tag;
    scene.selectionAnchor = self->textDragAnchor;
    scene.selectionFocus = *offset;
    scene.changed(tag);
    requestRedraw(self);
  }
}

void focusView(UnikitHost *self, int next) {
  auto &h = *self->host;
  auto &scene = h.scene;
  int prev = scene.activeInput ? scene.activeInput : scene.focusedTag;
  if (next > 1) {
    if (scene.revealTag(next)) {
      for (const auto &ev : std::exchange(scene.scrollEvents, {})) h.dispatchScroll(ev);
    }
  }
  if (prev > 1 && prev != next && scene.nodes.contains(prev)) {
    if (scene.nodes.at(prev).props.kind == 6) {
      focus(h, 0);
    } else {
      h.dispatchInput(makeInput(scene, prev, 5, 0, 0, 0));
    }
  }
  if (next > 1 && scene.nodes.contains(next)) {
    if (scene.nodes.at(next).props.kind == 6) {
      focus(h, next);
      scene.focusedTag = next;
    } else {
      scene.focusedTag = next;
      scene.changed(next);
      h.dispatchInput(makeInput(scene, next, 4, 0, 0, 0));
    }
  } else {
    scene.focusedTag = 1;
  }
  syncFocus(self);
  requestRedraw(self);
}

void cycleTabFocus(UnikitHost *self, bool reverse) {
  auto &scene = self->host->scene;
  std::vector<int> list;
  auto collect = [&](auto &rec, int tag) -> void {
    auto it = scene.nodes.find(tag);
    if (it == scene.nodes.end()) return;
    if (tag != 1 && canFocusTag(scene, tag)) list.push_back(tag);
    for (int child : it->second.children) rec(rec, child);
  };
  int top = topModal(scene);
  collect(collect, top ? top : 1);
  if (list.empty()) return;
  int cur = scene.activeInput ? scene.activeInput : scene.focusedTag;
  auto pos = std::find(list.begin(), list.end(), cur);
  int next = list.front();
  if (pos == list.end()) next = reverse ? list.back() : list.front();
  else {
    size_t idx = size_t(pos - list.begin());
    next = list[reverse ? (idx == 0 ? list.size() - 1 : idx - 1) : ((idx + 1) % list.size())];
  }
  focusView(self, next);
}

bool keyboardScroll(UnikitHost *self, const std::string &name) {
  auto &h = *self->host;
  auto &scene = h.scene;
  auto findScroll = [&](int start) -> int {
    for (int tag = start; tag > 1;) {
      auto it = scene.nodes.find(tag);
      if (it == scene.nodes.end()) break;
      const auto &p = it->second.props;
      if (p.kind == 5 && !p.scroll_disabled && inActiveOverlay(scene, tag)) {
        auto m = scene.metrics(tag);
        float maxOff = p.horizontal ? m.content_width - m.width : m.content_height - m.height;
        if (maxOff > 0) return tag;
      }
      tag = it->second.parent;
    }
    return 0;
  };
  int scrollTag = findScroll(scene.focusedTag);
  if (!scrollTag) {
    int top = topModal(scene);
    std::vector<int> stack{top ? top : 1};
    while (!stack.empty()) {
      int tag = stack.back();
      stack.pop_back();
      auto it = scene.nodes.find(tag);
      if (it == scene.nodes.end()) continue;
      const auto &p = it->second.props;
      if (p.kind == 5 && !p.scroll_disabled && inActiveOverlay(scene, tag)) {
        auto m = scene.metrics(tag);
        float maxOff = p.horizontal ? m.content_width - m.width : m.content_height - m.height;
        if (maxOff > 0) {
          scrollTag = tag;
          break;
        }
      }
      for (auto cit = it->second.children.rbegin(); cit != it->second.children.rend(); ++cit) stack.push_back(*cit);
    }
  }
  if (!scrollTag) return false;
  const auto &node = scene.nodes.at(scrollTag);
  bool horiz = node.props.horizontal != 0;
  auto m = scene.metrics(scrollTag);
  float viewport = horiz ? m.width : m.height;
  float maximum = std::max(0.f, horiz ? m.content_width - m.width : m.content_height - m.height);
  float delta = 0;
  float target = node.offset;
  if (name == "ArrowDown" && !horiz) delta = 40.f;
  else if (name == "ArrowUp" && !horiz) delta = -40.f;
  else if (name == "ArrowRight" && horiz) delta = 40.f;
  else if (name == "ArrowLeft" && horiz) delta = -40.f;
  else if (name == "PageDown") delta = std::max(40.f, viewport * 0.9f);
  else if (name == "PageUp") delta = -std::max(40.f, viewport * 0.9f);
  else if (name == "Home") target = 0.f;
  else if (name == "End") target = maximum;
  else return false;
  if (delta != 0) target = node.props.snap_mode != 0 ? scene.snapStep(scrollTag, node.offset, delta) : node.offset + delta;
  if (auto ev = scene.setOffset(scrollTag, target)) {
    h.dispatchScroll(*ev);
    requestRedraw(self);
    return true;
  }
  return false;
}

void unikit_host_focus(UnikitHost *host, bool active) {
  if (!host || !host->host) return;
  try {
    if (!active) {
      host->draggingInput = 0;
      host->draggingText = 0;
      preedit(*host->host, {});
      if (!host->host->failed) host->host->gesturePointer("cancel", 0, 0);
    }
    if (!host->host->failed) host->host->appState(active ? "active" : "inactive");
    requestRedraw(host);
  } catch (const std::exception &error) {
    std::fprintf(stderr, "unikit-skia: %s\n", error.what());
  }
}

void unikit_host_appearance(UnikitHost *host, bool dark) {
  if (!host) return;
  host->dark = dark;
  if (!host->host) return;
  try {
    if (!host->host->failed) host->host->appearance(dark);
    requestRedraw(host);
  } catch (const std::exception &error) {
    std::fprintf(stderr, "unikit-skia: %s\n", error.what());
  }
}

void unikit_host_pointer_modifiers(UnikitHost *host, bool shift) {
  if (host) host->shiftHeld = shift;
}

void unikit_host_pointer(UnikitHost *host, uint32_t phase, float x, float y) {
  if (!host || !host->host || host->host->failed || !std::isfinite(x) || !std::isfinite(y)) return;
  try {
    auto &scene = host->host->scene;
    if (phase == 0) {
      if (host->pointerDown) {
        auto hit = scene.hit(x, y);
        int target = hit ? hit->tag : host->pressedTag;
        if (target > 1 && scene.nodes.contains(target)) {
          fb_input input = makeInput(scene, target, 7, x, y, host->pressedFlags);
          host->host->dispatchInput(input);
        }
        host->host->gesturePointer("move", x, y);
        if (host->draggingInput && !host->host->draggingScroll()) dragTextInput(host, x, y);
        else if (host->draggingInput && host->host->draggingScroll()) host->draggingInput = 0;
        if (host->draggingText && !host->host->draggingScroll()) dragSelectableText(host, x, y);
        else if (host->draggingText && host->host->draggingScroll()) host->draggingText = 0;
        syncFocus(host);
        updateCursor(host, x, y);
        return;
      }
      hoverMove(host, x, y);
      return;
    }
    if (phase == 1) {
      auto hit = scene.hit(x, y);
      if (scene.activeInput && (!hit || hit->tag != scene.activeInput)) {
        focus(*host->host, 0);
        hit = scene.hit(x, y);
      }
      host->pressedTag = hit ? hit->tag : 0;
      host->pressedFlags = 16;
      host->pointerDown = true;
      if (hit && hit->tag > 1 && scene.nodes.contains(hit->tag) && scene.nodes.at(hit->tag).props.kind == 6 &&
          scene.nodes.at(hit->tag).props.input_limit != 0) {
        scene.clearSelection();
        clickTextInput(host, hit->tag, x, y, host->shiftHeld);
      } else if (hit && hit->tag > 1 && scene.nodes.contains(hit->tag) && scene.nodes.at(hit->tag).props.kind == 2 &&
                 scene.nodes.at(hit->tag).props.selectable != 0) {
        clickSelectableText(host, hit->tag, x, y, host->shiftHeld);
      } else if (scene.clearSelection()) {
        requestRedraw(host);
      }
      host->shiftHeld = false;
      if (hit && hit->tag > 1 && scene.nodes.contains(hit->tag)) {
        fb_input input = makeInput(scene, hit->tag, 9, x, y, host->pressedFlags);
        host->host->dispatchInput(input);
      }
      host->hoverTag = hit ? hit->tag : 0;
      host->host->gesturePointer("down", x, y);
      syncFocus(host);
      updateCursor(host, x, y);
      return;
    }
    if (phase == 2) {
      if (host->draggingInput) {
        dragTextInput(host, x, y);
        host->draggingInput = 0;
      }
      if (host->draggingText) {
        dragSelectableText(host, x, y);
        host->draggingText = 0;
      }
      auto hit = scene.hit(x, y);
      int target = hit ? hit->tag : host->pressedTag;
      if (target > 1 && scene.nodes.contains(target)) {
        fb_input input = makeInput(scene, target, 10, x, y, 0);
        host->host->dispatchInput(input);
      } else if (host->pressedTag > 1) {
        host->host->cancelPointer();
      }
      host->pointerDown = false;
      host->host->gesturePointer("up", x, y);
      host->pressedTag = 0;
      host->pressedFlags = 0;
      syncFocus(host);
      hoverMove(host, x, y);
      return;
    }
    if (phase == 3) {
      host->draggingInput = 0;
      host->draggingText = 0;
      int target = host->pressedTag;
      if (target > 1 && scene.nodes.contains(target)) {
        fb_input input = makeInput(scene, target, 11, x, y, 0);
        host->host->dispatchInput(input);
      } else if (target > 1) {
        host->host->cancelPointer();
      }
      host->pointerDown = false;
      host->host->gesturePointer("cancel", x, y);
      host->pressedTag = 0;
      host->pressedFlags = 0;
      syncFocus(host);
      updateCursor(host, x, y);
      return;
    }
    if (phase == 4) {
      host->draggingInput = 0;
      if (host->hoverTag > 1 && scene.nodes.contains(host->hoverTag)) {
        fb_input input = makeInput(scene, host->hoverTag, 8, x, y, 0);
        host->host->dispatchInput(input);
      }
      host->hoverTag = 0;
      if (host->callbacks.set_cursor && host->cursor != 0) {
        host->cursor = 0;
        host->callbacks.set_cursor(host->callback_ctx, 0);
      }
      return;
    }
  } catch (const std::exception &error) {
    if (host->host) host->host->failed = true;
    setFatalFromException(host, error);
    std::fprintf(stderr, "unikit-skia: %s\n", error.what());
  }
}

void unikit_host_wheel(UnikitHost *host, float x, float y, float dx, float dy) {
  if (!host || !host->host || host->host->failed || !std::isfinite(x) || !std::isfinite(y) ||
      !std::isfinite(dx) || !std::isfinite(dy))
    return;
  try {
    host->host->gesturePointer("cancel", x, y);
    host->host->scroll(x, y, dx, dy);
    syncFocus(host);
    requestRedraw(host);
  } catch (const std::exception &error) {
    if (host->host) host->host->failed = true;
    setFatalFromException(host, error);
    std::fprintf(stderr, "unikit-skia: %s\n", error.what());
  }
}

void unikit_host_preedit(UnikitHost *host, const char *utf8, size_t len) {
  if (!host || !host->host || host->host->failed) return;
  try {
    std::string value;
    if (utf8 && len && len <= FB_MAX_INPUT_BYTES) value.assign(utf8, len);
    preedit(*host->host, std::move(value));
    syncFocus(host);
    restartCaretBlink(host);
    requestRedraw(host);
  } catch (const std::exception &error) {
    std::fprintf(stderr, "unikit-skia: %s\n", error.what());
  }
}

void unikit_host_key(UnikitHost *host, const char *key_utf8, size_t key_len, const char *text_utf8, size_t text_len,
                     bool shift, bool ime) {
  if (!host || !host->host || host->host->failed) return;
  try {
    std::string name;
    if (key_utf8 && key_len <= FB_MAX_INPUT_BYTES) name.assign(key_utf8, key_len);
    std::string text;
    if (text_utf8 && text_len <= FB_MAX_INPUT_BYTES) text.assign(text_utf8, text_len);
    if (!ime) host->shiftHeld = shift;
    auto &h = *host->host;
    auto &scene = h.scene;
    if (!ime && name == "Tab") {
      if (!scene.activeInput || scene.nodes.at(scene.activeInput).preedit.empty()) {
        cycleTabFocus(host, shift);
        return;
      }
    }
    if (!ime && name == "Escape") {
      if (scene.clearSelection()) {
        requestRedraw(host);
        return;
      }
      if (topModal(scene) && h.requestModalClose()) {
        syncFocus(host);
        requestRedraw(host);
        return;
      }
      if (scene.activeInput) {
        focus(h, 0);
        syncFocus(host);
        requestRedraw(host);
        return;
      }
    }
    preedit(h, {});
    int tag = scene.activeInput;
    if (!tag && !ime) {
      if (scene.selectionTag) {
        if (name == "Copy") {
          auto selected = scene.selectedText();
          if (!selected.empty()) unikit_clipboard_write(selected.data(), selected.size());
          return;
        }
        if (name == "SelectAll" && scene.nodes.contains(scene.selectionTag)) {
          scene.selectionAnchor = 0;
          scene.selectionFocus = utf16Length(scene.nodes.at(scene.selectionTag).text);
          scene.changed(scene.selectionTag);
          requestRedraw(host);
          return;
        }
      }
      if ((name == "Enter" || name == "Space") && scene.focusedTag > 1 && scene.nodes.contains(scene.focusedTag) &&
          canFocusTag(scene, scene.focusedTag) && scene.nodes.at(scene.focusedTag).props.kind != 6) {
        h.dispatchInput(makeInput(scene, scene.focusedTag, 6, 0, 0, 0));
        syncFocus(host);
        requestRedraw(host);
        return;
      }
      if (keyboardScroll(host, name)) return;
      return;
    }
    if (tag && !ime) {
      if (name == "Backspace") h.edit(tag, 6, {}, 0, 0);
      else if (name == "Enter") h.edit(tag, 6, "\n", 0, 0);
      else if (!text.empty() && static_cast<unsigned char>(text[0]) >= 32 && name != "Delete")
        h.edit(tag, 6, text, 0, 0);
      if (h.scene.activeInput != tag) {
        requestRedraw(host);
        return;
      }
    }
    key(host, h, ime ? std::string{} : name, std::move(text), shift);
    syncFocus(host);
    restartCaretBlink(host);
    requestRedraw(host);
  } catch (const std::exception &error) {
    std::fprintf(stderr, "unikit-skia: %s\n", error.what());
  }
}

void unikit_host_image_ready(UnikitHost *host, uint64_t id, const uint8_t *bytes, size_t len) {
  if (!host || !host->host || host->host->failed || !id) return;
  try {
    auto &scene = host->host->scene;
    auto it = scene.transfers.find(id);
    auto image = it != scene.transfers.end() ? it->second.lock() : nullptr;
    if (it != scene.transfers.end()) scene.transfers.erase(it);
    if (!image) return;
    auto decoded = (bytes && len) ? decodeBytes(bytes, len) : DecodedImage{};
    image->pixels = std::move(decoded.image);
    image->animation = std::move(decoded.animation);
    image->done = true;
    image->transfer.reset();
    if (scene.requestFrame) scene.requestFrame();
    if (host->callbacks.wake) host->callbacks.wake(host->callback_ctx);
    host->host->tick();
    syncFocus(host);
    requestRedraw(host);
  } catch (const std::exception &error) {
    std::fprintf(stderr, "unikit-skia: %s\n", error.what());
  }
}

bool unikit_host_render_xrgb(UnikitHost *host, uint32_t *out_pixels, uint32_t width, uint32_t height, float scale) {
  if (!host || !host->host || !out_pixels || !width || !height || !std::isfinite(scale) || scale <= 0) return false;
  try {
    const uint64_t surfaceRev = g_surfaceGlobalRevision.load(std::memory_order_acquire);
    auto &scene = host->host->scene;
    auto drawOverlay = [&](SkCanvas &canvas) {
      if (host->fatalError.empty()) return;
      canvas.save();
      canvas.scale(scale, scale);
      paintRedBox(canvas, float(width) / scale, float(height) / scale, host->fatalTitle, host->fatalMessage,
                  host->fatalStack);
      canvas.restore();
    };
    if (host->vulkan && skiaVulkanActive(host->vulkan)) {
      if (!host->surface || host->surfaceWidth != int(width) || host->surfaceHeight != int(height) || !host->gpuSurface) {
        host->surface = skiaVulkanSurface(host->vulkan, int(width), int(height));
        host->surfaceWidth = int(width);
        host->surfaceHeight = int(height);
        host->gpuSurface = bool(host->surface);
        if (!host->surface) {
          host->compositor = Compositor{};
          skiaVulkanDestroy(host->vulkan);
          host->vulkan = nullptr;
          host->gpuSurface = false;
        }
      }
      if (host->surface && host->gpuSurface) {
        host->compositor.compose(scene, *host->surface, scale);
        drawOverlay(*host->surface->getCanvas());
        bool ok = skiaVulkanSubmit(host->vulkan, *host->surface) &&
                  skiaVulkanReadPixels(host->vulkan, *host->surface, out_pixels, int(width), int(height));
        if (ok) {
          size_t count = size_t(width) * size_t(height);
          for (size_t i = 0; i < count; ++i) out_pixels[i] &= 0x00ffffffu;
          scene.dirty = false;
          host->lastSurfaceRevision = surfaceRev;
          host->rendered = true;
          return true;
        }
        host->compositor = Compositor{};
        host->surface.reset();
        host->surfaceWidth = host->surfaceHeight = 0;
        host->gpuSurface = false;
        skiaVulkanDestroy(host->vulkan);
        host->vulkan = nullptr;
      }
    }
    auto info = SkImageInfo::Make(int(width), int(height), kBGRA_8888_SkColorType, kPremul_SkAlphaType, nullptr);
    auto target = SkSurfaces::WrapPixels(info, out_pixels, size_t(width) * 4);
    if (!target) return false;
    host->compositor.compose(scene, *target, scale);
    drawOverlay(*target->getCanvas());
    size_t count = size_t(width) * size_t(height);
    for (size_t i = 0; i < count; ++i) out_pixels[i] &= 0x00ffffffu;
    scene.dirty = false;
    host->lastSurfaceRevision = surfaceRev;
    host->rendered = true;
    return true;
  } catch (const std::exception &error) {
    std::fprintf(stderr, "unikit-skia: %s\n", error.what());
    return false;
  }
}

bool unikit_host_attach_surface(UnikitHost *host, uint32_t surface_kind, void *display, uintptr_t window) {
  if (!host) return false;
  if (surface_kind == 0) {
    if (host->vulkan) skiaVulkanDetachSurface(host->vulkan);
    return true;
  }
  if (surface_kind > 3 || !display || !window) return false;
  if (!host->vulkan || !skiaVulkanActive(host->vulkan)) return false;
  return skiaVulkanAttachSurface(host->vulkan, surface_kind, display, window);
}

bool unikit_host_present_gpu(UnikitHost *host, uint32_t width, uint32_t height, float scale) {
  if (!host || !host->host || !host->vulkan || !width || !height || !std::isfinite(scale) || scale <= 0 ||
      !skiaVulkanSwapchainReady(host->vulkan))
    return false;
  try {
    const uint64_t surfaceRev = g_surfaceGlobalRevision.load(std::memory_order_acquire);
    auto &scene = host->host->scene;
    bool ok = skiaVulkanPresent(host->vulkan, int(width), int(height), [&](SkSurface &surface) {
      host->compositor.compose(scene, surface, scale);
      if (!host->fatalError.empty()) {
        auto &canvas = *surface.getCanvas();
        canvas.save();
        canvas.scale(scale, scale);
        paintRedBox(canvas, float(surface.width()) / scale, float(surface.height()) / scale,
                    host->fatalTitle, host->fatalMessage, host->fatalStack);
        canvas.restore();
      }
    });
    if (!ok) return false;
    scene.dirty = false;
    host->lastSurfaceRevision = surfaceRev;
    host->rendered = true;
    return true;
  } catch (const std::exception &error) {
    std::fprintf(stderr, "unikit-skia: %s\n", error.what());
    return false;
  }
}

bool unikit_host_gpu_active(const UnikitHost *host) {
  return host && host->vulkan && skiaVulkanActive(host->vulkan);
}

bool unikit_host_needs_redraw(const UnikitHost *host) {
  if (!host || !host->host) return false;
  const auto &scene = host->host->scene;
  const uint64_t surfaceRev = g_surfaceGlobalRevision.load(std::memory_order_acquire);
  return !host->rendered || scene.dirty || scene.focusRequest.has_value() ||
         host->lastSurfaceRevision != surfaceRev;
}

bool unikit_host_accessibility_json(const UnikitHost *host, UnikitStringCallback cb, void *ctx) {
  if (!host || !host->host || !cb) return false;
  try {
    const auto &scene = host->host->scene;
    int top = topModal(scene);
    std::string nodesJson;
    bool first = true;
    SkMatrix root = SkMatrix::Scale(scene.scale, scene.scale);
    collectAccessNode(scene, 1, root, top, nodesJson, first);
    int focused = scene.activeInput ? scene.activeInput : scene.focusedTag;
    std::string out = "{\"epoch\":";
    out += std::to_string(scene.epoch);
    out += ",\"focusedId\":";
    out += std::to_string(focused > 0 ? focused : 1);
    out += ",\"rootId\":1,\"nodes\":[";
    out += nodesJson;
    out += "]}";
    cb(ctx, out.data(), out.size());
    return true;
  } catch (...) {
    return false;
  }
}

bool unikit_host_accessibility_action(UnikitHost *host, uint64_t node_id, uint32_t action) {
  if (!host || !host->host || host->host->failed || node_id == 0 || node_id > uint64_t(INT32_MAX)) return false;
  try {
    auto &scene = host->host->scene;
    int tag = int(node_id);
    auto it = scene.nodes.find(tag);
    if (it == scene.nodes.end()) return false;
    if (tag != 1 && !accessVisible(scene, tag)) return false;
    for (int current = tag; current != 1;) {
      auto cit = scene.nodes.find(current);
      if (cit == scene.nodes.end()) return false;
      if (current != tag && !accessVisible(scene, current)) return false;
      current = cit->second.parent;
      if (!current) return false;
    }
    if (tag != 1 && !inActiveOverlay(scene, tag)) return false;
    const auto &p = it->second.props;
    if ((p.accessibility & 4) != 0) return false;
    if (action == 1) {
      if (!canFocusTag(scene, tag)) return false;
      focusView(host, tag);
      return true;
    }
    if (action == 2) {
      if (p.kind == 6) {
        if (p.input_limit == 0) return false;
        focus(*host->host, tag);
        syncFocus(host);
        scene.focusedTag = tag;
        restartCaretBlink(host);
        requestRedraw(host);
        return true;
      }
      if (!(p.kind == 1 && canFocusTag(scene, tag))) return false;
      auto rect = accessBoundsAt(scene, tag, 1.f);
      if (!rect) return false;
      float cx = rect->x + rect->width * 0.5f;
      float cy = rect->y + rect->height * 0.5f;
      unikit_host_pointer(host, 1, cx, cy);
      unikit_host_pointer(host, 2, cx, cy);
      return true;
    }
    return false;
  } catch (...) {
    return false;
  }
}

uint64_t unikit_host_accessibility_revision(const UnikitHost *host) {
  if (!host || !host->host) return 0;
  const auto &scene = host->host->scene;
  if (scene.revision != host->accessibilitySceneRevision || scene.activeInput != host->accessibilityInput ||
      scene.focusedTag != host->accessibilityFocus) {
    host->accessibilitySceneRevision = scene.revision;
    host->accessibilityInput = scene.activeInput;
    host->accessibilityFocus = scene.focusedTag;
    ++host->accessibilityRevision;
  }
  return host->accessibilityRevision;
}

}

int main(int argc, char **argv) {
  try {
    if (argc != 4) throw std::runtime_error("Expected APP BUNDLE_DIR STORAGE_FILE");
    return unikit_skia_window_run(argv[1], argv[2], argv[3]);
  } catch (const std::exception &error) {
    std::fprintf(stderr, "unikit-skia: %s\n", error.what());
    return 1;
  }
}
