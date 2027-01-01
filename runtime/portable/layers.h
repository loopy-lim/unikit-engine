#pragma once
#include <include/core/SkImage.h>
#include <array>
#include <functional>
#include <unordered_map>
#include <vector>

class SkCanvas;
struct Scene;

class LayerCache {
  struct Stamp {
    int tag;
    uint64_t generation, revision, paintVersion;
    uint32_t image, background;
    float opacity;
    std::array<float, 6> transform;
    bool operator==(const Stamp &) const = default;
  };
  struct Layer {
    std::vector<Stamp> content;
    uint64_t lastFrame;
    float scale;
    sk_sp<SkImage> image;
    size_t bytes = 0;
  };
  std::unordered_map<int, Layer> entries;
  std::vector<Stamp> stamps;
  std::vector<int> candidates;
  size_t bytes = 0;
  uint64_t frame = 0;
  const void *context = nullptr;
  bool collect(const Scene &, int tag, bool root);
  void discard(int tag);

 public:
  static constexpr size_t budget = 32u << 20;
  uint64_t hits = 0, recordings = 0;
  size_t residentBytes() const { return bytes; }
  bool contains(int tag) const { return entries.contains(tag); }
  const std::vector<int> &pendingRecordings() const { return candidates; }
  void begin(SkCanvas &canvas);
  bool draw(SkCanvas &canvas, const Scene &scene, int tag, const std::function<void(SkCanvas &)> &paint);
  void end(const Scene &scene, bool partial);
};
