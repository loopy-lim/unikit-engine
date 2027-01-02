#pragma once
#include <include/core/SkRegion.h>
#include <include/core/SkSurface.h>
#include <unordered_map>

class SkMatrix;
struct Scene;

class Compositor {
  struct Record {
    uint64_t frame = 0, version = 0, generation = 0, surfaceRevision = 0;
    SkIRect bounds = SkIRect::MakeEmpty();
    bool editing = false;
    bool flashing = false;
  };
  std::unordered_map<int, Record> records;
  sk_sp<SkSurface> backing;
  const Scene *source = nullptr;
  const void *context = nullptr;
  float scale = 0;
  uint64_t frame = 0;
  SkIRect viewport = SkIRect::MakeEmpty();
  SkRegion damage;
  void invalidate(const SkIRect &bounds);
  SkIRect preroll(const Scene &, int tag, SkMatrix matrix, SkIRect clip, SkIRect layer);

 public:
  static SkIRect directViewport(const Scene &, SkISize pixels, float scale);
  void compose(const Scene &, SkSurface &target, float pixelScale);
  bool intersects(int tag) const;
  const SkRegion &lastDamage() const { return damage; }
};
