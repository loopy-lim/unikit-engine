#pragma once
#include "fabric_bridge.h"
#ifndef UNIKIT_CLAY
#include "layers.h"
#include <include/core/SkImage.h>
#include <include/core/SkImageFilter.h>
#include <include/core/SkPicture.h>
#endif
#include <chrono>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <span>
#include <vector>
#include "desktop-safe-area.h"

class SkCanvas;
class SkMatrix;
class SkRRect;
class SkSurface;
class Compositor;
struct SkRect;
namespace facebook::jsi { class Runtime; }
namespace facebook::react { class CallInvoker; }

struct ImageFetch {
  std::string uri, method, body;
  std::vector<std::pair<std::string, std::string>> headers;
};

inline std::string encodeImageFetch(const ImageFetch &request) {
  std::string wire;
  auto put = [&](std::string_view value) {
    const uint32_t size = uint32_t(value.size());
    wire.append(reinterpret_cast<const char *>(&size), sizeof size);
    wire.append(value);
  };
  put(request.uri);
  put(request.method);
  put(request.body);
  const uint32_t count = uint32_t(request.headers.size());
  wire.append(reinterpret_cast<const char *>(&count), sizeof count);
  for (const auto &[name, value] : request.headers) {
    put(name);
    put(value);
  }
  return wire;
}

#ifndef UNIKIT_CLAY
struct ImageAnimation {
  std::vector<sk_sp<SkImage>> frames;
  std::vector<int> durations;
};
struct DecodedImage {
  sk_sp<SkImage> image;
  std::shared_ptr<ImageAnimation> animation;
};
struct RemoteImage {
  struct Transfer;
  std::shared_ptr<Transfer> transfer;
  sk_sp<SkImage> pixels;
  std::shared_ptr<ImageAnimation> animation;
  ImageFetch request;
  bool done = false;
};
#endif

#if defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
inline int utf16Units(const std::string &s) {
  int units = 0;
  for (unsigned char c : s) if ((c & 0xc0) != 0x80) units += c >= 0xf0 ? 2 : 1;
  return units;
}
#endif

struct SvgNode;
struct AnimationClock;
struct Scene {
  struct Node {
    fb_mutation props{};
    std::string text, placeholder;
    std::string role, label, value;
    int32_t edits = 0, start = -1, end = -1;
    std::shared_ptr<SvgNode> svg;
    std::string preedit;
    ImageFetch imageSource;
    std::string imageFallback;
    bool caretAtStart = false;
#ifdef UNIKIT_CLAY
    std::vector<fb_text_run> runs;
    std::optional<size_t> claySlot;
    bool clayHasAssets = false;
    bool singleLine = false;
    float textScale = 1.f;
    std::string imageUri;
    uint64_t remoteImage = 0;
    std::pair<size_t, size_t> selectionBytes() const;
    void layoutText();
#else
    sk_sp<SkImage> image;
    sk_sp<SkImage> fallbackImage;
    std::shared_ptr<ImageAnimation> animation;
    size_t imageFrameIndex = 0;
    std::chrono::steady_clock::time_point imageFrameStarted{};
    std::shared_ptr<RemoteImage> remote;
    sk_sp<SkPicture> paragraph;
    std::vector<uint8_t> effects, filters;
#endif
    void replaceInput(std::string value);
    void layoutInput();
    std::vector<int> children;
    int parent = 0;
    float offset = 0;
    uint64_t scrollSequence = 0, revision = 0, paintVersion = 0;
    std::vector<float> snapOffsets;
    std::vector<fb_text_run> textRuns;
    std::vector<fb_placeholder> placeholders;
    bool refreshing = false;
    float pullDistance = 0;
    std::chrono::steady_clock::time_point flashUntil{};
    float wheelSnapAccum = 0;
    std::chrono::steady_clock::time_point wheelSnapAt{};
    std::chrono::steady_clock::time_point imageFadeStart{};
  };
  std::unordered_map<int, Node> nodes{{1, Node{}}};
  uint64_t revision = 0;
  float imageFadeAlpha(const Node &node) const;
  bool imageFading() const;
  void tickImageFades();
#ifdef UNIKIT_CLAY
  fb_image_result imageSize(const std::string &uri) const;
  uint64_t nextImage = 0;
  std::unordered_map<uint64_t, std::pair<int, uint64_t>> imageUsers;
  std::vector<std::pair<uint64_t, ImageFetch>> imageRequests;
  uint64_t requestImage(const ImageFetch &source, int tag = 0, uint64_t transaction = 0);
  void releaseImage(uint64_t id);
#else
  mutable LayerCache layers;
  mutable std::unordered_map<std::string, sk_sp<SkImage>> imageCache;
  mutable std::unordered_map<std::string, std::shared_ptr<ImageAnimation>> imageAnimations;
#endif
  std::vector<fb_scroll> scrollEvents;
#if defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
  std::function<void(const fb_scroll_command &)> scrollTo;
#endif
#ifdef UNIKIT_SKIA
  std::function<void(uint64_t, const std::string &)> imageRequest;
  std::unordered_map<uint64_t, std::weak_ptr<RemoteImage>> transfers;
  uint64_t nextTransfer = 0;
  std::optional<int> inputOffsetAt(int tag, float x, float y) const;
  std::optional<int> textOffsetAt(int tag, float x, float y) const;
  int selectionTag = 0, selectionAnchor = 0, selectionFocus = 0;
  std::string selectedText() const;
  bool clearSelection();
#endif
  std::shared_ptr<AnimationClock> animations;
  std::function<void()> requestFrame;
  bool animating() const;
  void advanceAnimations(std::span<const int> mounted = {});
  std::optional<std::unordered_set<int>> changes;
  void changed(int tag) {
    dirty = true;
    if (auto it = nodes.find(tag); it != nodes.end()) it->second.paintVersion = ++revision;
    if (changes) changes->insert(tag);
  }
  bool dirty = false;
  bool caretVisible = true;
  int activeInput = 0;
  int focusedTag = 1;
  float scale = 1.f;
  uint64_t epoch = 1;
  std::optional<int> focusRequest;
  std::string assetRoot;
  void apply(const fb_batch &batch);
#ifndef UNIKIT_CLAY
  std::unordered_map<std::string, std::weak_ptr<RemoteImage>> downloads;
  std::unordered_map<int, uint64_t> pendingImages;
  std::shared_ptr<RemoteImage> request(const ImageFetch &source);
  void pollDownloads();
  DecodedImage decode(const std::string &uri) const;
  std::optional<fb_layout> frame(int tag) const;
  static SkMatrix transform(const fb_mutation &props);
  void paint(SkCanvas &canvas, const Compositor *compositor = nullptr) const;
  void paintSvg(SkCanvas &canvas, int tag) const;
  uint32_t cursorAt(float x, float y) const;
#endif
  std::optional<fb_input> hit(float x, float y) const;
  std::vector<fb_scroll> scroll(float x, float y, float dx, float dy);
  fb_scroll metrics(int tag) const;
  std::optional<fb_scroll> setOffset(int tag, float offset, bool programmatic = false);
  std::vector<int> orderedChildren(int tag) const;
  float snapTarget(int tag, float target, float from, float velocity) const;
  float snapStep(int tag, float from, float direction) const;
  bool revealTag(int tag);
  std::chrono::steady_clock::time_point nextFlashDeadline() const;
  bool expireScrollFlashes(std::chrono::steady_clock::time_point now);
  bool scrollbarGeometry(int tag, float &trackStart, float &trackSpan, float &thumbStart, float &thumbLen, float &limit) const;
};

#ifdef UNIKIT_SKIA
struct HostInvokerPump {
  virtual ~HostInvokerPump() = default;
  virtual void pumpSyncTasks() = 0;
};
bool unikitIsLiveSurfaceUri(std::string_view uri);
sk_sp<SkImage> unikitSurfaceImage(std::string_view uri);
uint64_t unikitSurfaceRevision(std::string_view uri);
void paintRedBox(SkCanvas &canvas, float width, float height, std::string_view title,
                 std::string_view message, std::string_view stack);
struct SkiaVulkan;
SkiaVulkan *skiaVulkanCreate();
void skiaVulkanDestroy(SkiaVulkan *vulkan);
bool skiaVulkanActive(const SkiaVulkan *vulkan);
sk_sp<SkSurface> skiaVulkanSurface(SkiaVulkan *vulkan, int width, int height);
bool skiaVulkanSubmit(SkiaVulkan *vulkan, SkSurface &surface);
bool skiaVulkanReadPixels(SkiaVulkan *vulkan, SkSurface &surface, uint32_t *pixels, int width, int height);
bool skiaVulkanAttachSurface(SkiaVulkan *vulkan, uint32_t kind, void *display, uintptr_t window);
void skiaVulkanDetachSurface(SkiaVulkan *vulkan);
bool skiaVulkanSwapchainReady(const SkiaVulkan *vulkan);
bool skiaVulkanPresent(SkiaVulkan *vulkan, int width, int height, const std::function<void(SkSurface &)> &draw);
#endif

#ifndef UNIKIT_CLAY
struct SkiaFilter {
  sk_sp<SkImageFilter> image;
  bool shadow = false;
};
SkiaFilter skiaDecodeFilter(const std::vector<uint8_t> &bytes);
void skiaDrawBorder(SkCanvas &canvas, const fb_mutation &props, const SkRRect &outer, bool aa, bool clip);
void skiaDrawOutline(SkCanvas &canvas, const fb_mutation &props, const SkRRect &outer, bool aa);
void skiaDrawEffectsOuter(SkCanvas &canvas, const std::vector<uint8_t> &bytes, const SkRRect &shape);
void skiaDrawEffectsInner(SkCanvas &canvas, const std::vector<uint8_t> &bytes, const SkRRect &shape);
bool skiaExpandEffectsBounds(const std::vector<uint8_t> &bytes, const SkRect &local, const SkMatrix &transform, SkRect &bounds);
bool skiaExpandFilterBounds(const std::vector<uint8_t> &bytes, const SkRect &local, const SkMatrix &transform, SkRect &bounds);
bool skiaExpandOutlineBounds(const fb_mutation &props, const SkRect &local, const SkMatrix &transform, SkRect &bounds);
#endif

struct WindowHost {
  Scene scene;
  virtual ~WindowHost() = default;
  virtual void appState(const char *) = 0;
  virtual void appearance(bool dark) = 0;
  virtual void openURL(const std::string &) = 0;
  virtual void resize(float, float, float) = 0;
  static double seconds();
  void pointer(float x, float y, bool down, double time = seconds());
  void drag(float x, float y, double time = seconds());
  void cancelGesture();
  void scroll(float x, float y, float dx, float dy);
#if defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
  void scrollTo(const fb_scroll_command &command);
  bool draggingScroll() const { return pan && pan->dragging; }
#endif
  void tick(double time = seconds());
  bool moving() const { return fling.has_value() || scene.animating() || scene.imageFading(); }
  virtual bool suspend(std::function<void()>) { return false; }
  virtual void acceptPointer(float x, float y, bool down, std::optional<fb_input> hit) = 0;
  virtual void dispatchScroll(const fb_scroll &event) = 0;
  virtual void dispatchRefresh(int) {}
  virtual void edit(int, uint32_t, std::string, int, int) = 0;
  virtual void stop() = 0;

 private:
  virtual void update() = 0;
  struct Target {
    int tag;
    uint64_t generation;
    bool horizontal, moved = false;
  };
  struct Pan {
    float x, y;
    double time;
    std::vector<Target> chain;
    bool dragging = false, horizontal = false;
    int active = 0;
    float velocity = 0;
    int refreshTag = 0;
    int scrollbarTag = 0;
    float scrollbarGrabOffset = 0;
  };
  struct Fling {
    Target target;
    float from, to;
    double start;
    bool programmatic = false;
  };
  std::optional<Pan> pan;
  std::optional<Fling> fling;
  bool current(const Target &target, bool programmatic = false) const;
  void endPan(double time, bool cancelled);
  void endFling();
};

struct Host final : WindowHost {
  struct Runtime;
  std::shared_ptr<facebook::react::DesktopSafeAreaState> safeArea = std::make_shared<facebook::react::DesktopSafeAreaState>();
  std::unique_ptr<Runtime> runtime;
  Host(const char *init, const char *bundle, const char *app, float width, float height, float scale,
       std::string storage = {}, const char *state = "active");
  using Install = std::function<void()>(*)(facebook::jsi::Runtime &, std::shared_ptr<facebook::react::CallInvoker>, const std::string &);
  Host(std::unique_ptr<facebook::jsi::Runtime> engine, const char *init, const char *bundle, const char *app,
       float width, float height, float scale, std::string storage, const char *state,
       std::optional<std::string> source = {}, std::function<void()> frame = {}, std::function<void()> work = {}, Install install = nullptr,
       std::function<void(uint64_t, const std::string &)> imageRequest = {},
       std::function<void(const std::string &, const std::string &, const std::string &)> fatal = {});
  void reportFatal(const std::string &title, const std::string &message, const std::string &stack);
  std::function<void(const std::string &, const std::string &, const std::string &)> fatal;
  bool failed = false;
  void appState(const char *state) override;
  void appearance(bool dark) override;
  void openURL(const std::string &url) override;
  ~Host() override;
  void resize(float width, float height, float scale) override;
  void acceptPointer(float x, float y, bool down, std::optional<fb_input> hit) override;
  void dispatchScroll(const fb_scroll &event) override;
  void dispatchRefresh(int tag) override;
  void acceptScroll(const fb_scroll &event, uint64_t sequence);
  void edit(int tag, uint32_t phase, std::string text, int start, int end) override;
#if defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
  bool moving() const;
  void gesturePointer(const std::string &phase, float x, float y);
#endif
#ifdef UNIKIT_CLAY
  void imageReady(uint64_t id, int width, int height);
#endif
#ifdef UNIKIT_SKIA
  void dispatchInput(const fb_input &input);
  void cancelPointer();
  bool requestModalClose();
#endif
  void drainPendingTasks();
  void update() override;
  void stop() override;
};
