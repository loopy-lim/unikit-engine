#pragma once
#include "fabric_bridge.h"
#include "layers.h"
#include <include/core/SkImage.h>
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
namespace skia::textlayout { class Paragraph; }
struct RemoteImage {
  struct Transfer;
  std::shared_ptr<Transfer> transfer;
  sk_sp<SkImage> pixels;
  bool done = false;
};

struct SvgNode;
struct AnimationClock;
struct Scene {
  struct Node {
    fb_mutation props{};
    std::string text, placeholder;
    int32_t edits = 0, start = -1, end = -1;
    sk_sp<SkImage> image;
    std::shared_ptr<RemoteImage> remote;
    std::shared_ptr<SvgNode> svg;
    void layoutInput();
    std::shared_ptr<skia::textlayout::Paragraph> paragraph;
    std::vector<int> children;
    int parent = 0;
    float offset = 0;
    uint64_t scrollSequence = 0, revision = 0, paintVersion = 0;
  };
  std::unordered_map<int, Node> nodes{{1, Node{}}};
  uint64_t revision = 0;
  mutable LayerCache layers;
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
  std::unordered_map<std::string, std::weak_ptr<RemoteImage>> downloads;
  std::unordered_map<int, uint64_t> pendingImages;
  std::shared_ptr<RemoteImage> request(const std::string &uri);
  void pollDownloads();
  sk_sp<SkImage> decode(const std::string &uri) const;
  std::optional<fb_layout> frame(int tag) const;
  void apply(const fb_batch &batch);
  static SkMatrix transform(const fb_mutation &props);
  void paint(SkCanvas &canvas, const Compositor *compositor = nullptr) const;
  void paintSvg(SkCanvas &canvas, int tag) const;
  std::optional<fb_input> hit(float x, float y) const;
  std::optional<fb_scroll> scroll(float x, float y, float dx, float dy);
  fb_scroll metrics(int tag) const;
  std::optional<fb_scroll> setOffset(int tag, float offset);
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
  };
  std::optional<Pan> pan;
  std::optional<Fling> fling;
  bool current(const Target &target) const;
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
  void drainPendingTasks();
  void update() override;
  void stop() override;
};
