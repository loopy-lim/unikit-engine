#include "compositor.h"
#include "host.h"
#include <include/core/SkCanvas.h>
#include <include/core/SkPaint.h>
#include <modules/skparagraph/include/Paragraph.h>

namespace {
SkRect textInk(const Scene::Node &node) {
  SkRect ink = SkRect::MakeEmpty();
  if (!node.paragraph || node.props.kind == 6) return ink;
  node.paragraph->extendedVisit([&](int, const skia::textlayout::Paragraph::ExtendedVisitorInfo *run) {
    if (!run) return;
    for (int i = 0; i < run->count; ++i) {
      auto pos = run->positions[i];
      ink.join(run->bounds[i].makeOffset(pos.x() + run->origin.x(), pos.y() + run->origin.y()));
    }
  });
  return ink.makeOffset(node.props.style.content_x, node.props.style.content_y);
}

SkIRect deviceBounds(SkRect rect, const SkMatrix &matrix, SkIRect clip) {
  if (rect.isEmpty() || clip.isEmpty()) return SkIRect::MakeEmpty();
  auto world = matrix.mapRect(rect);
  if (!world.isFinite()) return clip;
  world.outset(2, 2);
  if (!world.intersect(SkRect::Make(clip))) return SkIRect::MakeEmpty();
  return world.roundOut();
}
}

SkIRect Compositor::directViewport(const Scene &scene, SkISize pixels, float scale) {
  const auto full = SkIRect::MakeSize(pixels);
  auto ink = SkIRect::MakeEmpty();
  auto visit = [&](auto &self, int tag, SkMatrix matrix) -> void {
    const auto &node = scene.nodes.at(tag);
    const auto &p = node.props;
    if (p.screen_hidden || ink == full) return;
    if (tag != 1) {
      matrix.preConcat(Scene::transform(p));
      const bool clipped = p.style.clip || p.kind == 5 || node.image;
      const bool background = p.style.background_rgba && p.style.background_rgba != 0xffffffff;
      if (p.kind == 12 || p.kind == 13) {
        ink = full;
        return;
      }
      if (background || clipped || node.paragraph || p.kind == 7) {
        auto local = SkRect::MakeWH(p.layout.width, p.layout.height);
        if (!clipped) local.join(textInk(node));
        ink.join(deviceBounds(local, matrix, full));
        if (clipped) return;
      }
    }
    for (int child : node.children) self(self, child, matrix);
  };
  visit(visit, 1, SkMatrix::Scale(scale, scale));
  auto inset = [](int size, int margin) {
    if (margin >= size / 4) return size / 4;
    if (margin >= size / 8) return size / 8;
    return 0;
  };
  if (ink.isEmpty()) return full.makeInset(full.width() / 4, full.height() / 4);
  return full.makeInset(inset(full.width(), std::min(ink.left(), full.right() - ink.right())),
                        inset(full.height(), std::min(ink.top(), full.bottom() - ink.bottom())));
}

void Compositor::invalidate(const SkIRect &bounds) {
  if (bounds.isEmpty() || damage.contains(bounds)) return;
  damage.op(bounds, SkRegion::kUnion_Op);
  if (damage.computeRegionComplexity() > 32) damage.setRect(viewport);
}

SkIRect Compositor::preroll(const Scene &scene, int tag, SkMatrix matrix, SkIRect clip, SkIRect layer) {
  const auto &node = scene.nodes.at(tag);
  const auto &p = node.props;
  if (p.screen_hidden || clip.isEmpty()) return SkIRect::MakeEmpty();
  auto &record = records[tag];
  bool editing = scene.activeInput == tag;
  bool changed = !record.frame || record.version != node.paintVersion || record.generation != p.generation ||
                 record.editing != editing;
  record.frame = frame;
  if (changed) {
    invalidate(record.bounds);
    record.version = node.paintVersion;
    record.generation = p.generation;
    record.editing = editing;
    record.ink = textInk(node);
  }
  SkIRect bounds = SkIRect::MakeEmpty();
  if (p.kind == 13) {
    bounds = clip;
  } else if (tag != 1) {
    matrix.preConcat(Scene::transform(p));
    auto local = SkRect::MakeWH(p.layout.width, p.layout.height);
    if (p.style.clip || p.kind == 5 || p.kind == 12 || node.image || (p.kind == 6 && !editing))
      clip = deviceBounds(local, matrix, clip);
    if (!editing) local.join(record.ink);
    bounds = deviceBounds(local, matrix, clip);
    if (p.kind == 5) matrix.preTranslate(p.horizontal ? -node.offset : 0, p.horizontal ? 0 : -node.offset);
  }
  auto childLayer = layer;
  if (layer.isEmpty() && p.kind == 1 && p.style.clip && scene.layers.contains(tag)) childLayer = clip;
  for (int child : node.children) bounds.join(preroll(scene, child, matrix, clip, childLayer));
  record.bounds = layer.isEmpty() ? bounds : layer;
  if (changed) invalidate(record.bounds);
  return bounds;
}

bool Compositor::intersects(int tag) const {
  auto it = records.find(tag);
  return it != records.end() && damage.intersects(it->second.bounds);
}

void Compositor::compose(const Scene &scene, SkSurface &target, float pixelScale) {
  auto output = target.getCanvas();
  auto info = target.imageInfo();
  viewport = info.bounds();
  damage.setEmpty();
  ++frame;
  if (!backing || source != &scene || context != output->recordingContext() || scale != pixelScale ||
      backing->imageInfo() != info || backing->props() != target.props()) {
    source = &scene;
    context = output->recordingContext();
    scale = pixelScale;
    records.clear();
    backing.reset();
    if (info.computeMinByteSize() <= (128u << 20)) backing = target.makeSurface(info);
    damage.setRect(viewport);
  }
  if (!backing) {
    SkAutoCanvasRestore restore(output, true);
    output->scale(scale, scale);
    scene.paint(*output);
    return;
  }
  preroll(scene, 1, SkMatrix::Scale(scale, scale), viewport, SkIRect::MakeEmpty());
  std::erase_if(records, [&](const auto &item) {
    if (item.second.frame == frame) return false;
    invalidate(item.second.bounds);
    return true;
  });
  if (!damage.isEmpty()) {
    for (int tag : scene.layers.pendingRecordings()) {
      if (auto it = records.find(tag); it != records.end()) invalidate(it->second.bounds);
    }
    auto canvas = backing->getCanvas();
    SkAutoCanvasRestore restore(canvas, true);
    bool partial = !damage.contains(viewport);
    if (partial) canvas->clipRegion(damage);
    canvas->scale(scale, scale);
    scene.paint(*canvas, partial ? this : nullptr);
  }
  SkPaint copy;
  copy.setBlendMode(SkBlendMode::kSrc);
  backing->draw(output, 0, 0, &copy);
}
