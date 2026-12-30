#pragma once
#include "fabric_bridge.h"
#ifndef UNIKIT_CLAY
#include "layers.h"
#include <include/core/SkImage.h>
#include <include/core/SkPicture.h>
#endif
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <span>
#include <vector>

class SkCanvas;
class SkMatrix;
class Compositor;
namespace facebook::jsi { class Runtime; }
namespace facebook::react { class CallInvoker; }
#ifndef UNIKIT_CLAY
struct RemoteImage {
  struct Transfer;
  std::shared_ptr<Transfer> transfer;
  sk_sp<SkImage> pixels;
  bool done = false;
};
#endif

#ifdef UNIKIT_CLAY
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
    int32_t edits = 0, start = -1, end = -1;
    std::shared_ptr<SvgNode> svg;
#ifdef UNIKIT_CLAY
    std::vector<fb_text_run> runs;
    std::optional<size_t> claySlot;
    bool clayHasAssets = false;
    bool singleLine = false, caretAtStart = false;
    std::string preedit, imageUri;
    uint64_t remoteImage = 0;
    std::pair<size_t, size_t> selectionBytes() const;
    void layoutText();
#else
    sk_sp<SkImage> image;
    std::shared_ptr<RemoteImage> remote;
    sk_sp<SkPicture> paragraph;
#endif
    void replaceInput(std::string value);
    void layoutInput();
    std::vector<int> children;
    int parent = 0;
    float offset = 0;
    uint64_t scrollSequence = 0, revision = 0, paintVersion = 0;
  };
  std::unordered_map<int, Node> nodes{{1, Node{}}};
  uint64_t revision = 0;
#ifdef UNIKIT_CLAY
  fb_image_result imageSize(const std::string &uri) const;
  uint64_t nextImage = 0;
  std::unordered_map<uint64_t, std::pair<int, uint64_t>> imageUsers;
  std::vector<std::pair<uint64_t, std::string>> imageRequests;
  uint64_t requestImage(const std::string &uri, int tag = 0, uint64_t transaction = 0);
  void releaseImage(uint64_t id);
  std::vector<fb_scroll> scrollEvents;
  std::function<void(const fb_scroll_command &)> scrollTo;
#else
  mutable LayerCache layers;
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
  int activeInput = 0;
  std::optional<int> focusRequest;
  std::string assetRoot;
  void apply(const fb_batch &batch);
#ifndef UNIKIT_CLAY
  std::unordered_map<std::string, std::weak_ptr<RemoteImage>> downloads;
  std::unordered_map<int, uint64_t> pendingImages;
  std::shared_ptr<RemoteImage> request(const std::string &uri);
  void pollDownloads();
  sk_sp<SkImage> decode(const std::string &uri) const;
  std::optional<fb_layout> frame(int tag) const;
  static SkMatrix transform(const fb_mutation &props);
  void paint(SkCanvas &canvas, const Compositor *compositor = nullptr) const;
  void paintSvg(SkCanvas &canvas, int tag) const;
#endif
  std::optional<fb_input> hit(float x, float y) const;
  std::optional<fb_scroll> scroll(float x, float y, float dx, float dy);
  fb_scroll metrics(int tag) const;
  std::optional<fb_scroll> setOffset(int tag, float offset, bool programmatic = false);
};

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
#ifdef UNIKIT_CLAY
  void scrollTo(const fb_scroll_command &command);
  bool draggingScroll() const { return pan && pan->dragging; }
#endif
  void tick(double time = seconds());
  bool moving() const { return fling.has_value() || scene.animating(); }
  virtual bool suspend(std::function<void()>) { return false; }
  virtual void acceptPointer(float x, float y, bool down, std::optional<fb_input> hit) = 0;
  virtual void dispatchScroll(const fb_scroll &event) = 0;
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
  std::unique_ptr<Runtime> runtime;
  Host(const char *init, const char *bundle, const char *app, float width, float height, float scale,
       std::string storage = {}, const char *state = "active");
  using Install = std::function<void()>(*)(facebook::jsi::Runtime &, std::shared_ptr<facebook::react::CallInvoker>, const std::string &);
  Host(std::unique_ptr<facebook::jsi::Runtime> engine, const char *init, const char *bundle, const char *app,
       float width, float height, float scale, std::string storage, const char *state,
       std::optional<std::string> source = {}, std::function<void()> frame = {}, std::function<void()> work = {}, Install install = nullptr);
  void appState(const char *state) override;
  void appearance(bool dark) override;
  void openURL(const std::string &url) override;
  ~Host() override;
  void resize(float width, float height, float scale) override;
  void acceptPointer(float x, float y, bool down, std::optional<fb_input> hit) override;
  void dispatchScroll(const fb_scroll &event) override;
  void acceptScroll(const fb_scroll &event, uint64_t sequence);
  void edit(int tag, uint32_t phase, std::string text, int start, int end) override;
#ifdef UNIKIT_CLAY
  bool moving() const;
  void imageReady(uint64_t id, int width, int height);
  void gesturePointer(const std::string &phase, float x, float y);
#endif
  void drainPendingTasks();
  void update() override;
  void stop() override;
};
