#include "layers.h"
#include "host.h"
#include <include/core/SkCanvas.h>
#include <include/core/SkColorSpace.h>
#include <include/core/SkSurface.h>
#include <algorithm>
#include <cmath>

void LayerCache::begin(SkCanvas &canvas) {
  ++frame;
  candidates.clear();
  if (context != canvas.recordingContext()) {
    entries.clear();
    bytes = 0;
    context = canvas.recordingContext();
  }
}

bool LayerCache::collect(const Scene &scene, int tag, bool root) {
  const auto &node = scene.nodes.at(tag);
  const auto &p = node.props;
  if (stamps.size() >= 512 || p.kind == 5 || p.kind == 6 || p.kind == 7) return false;
  Stamp stamp{tag, p.generation, node.revision, node.paintVersion, node.image ? node.image->uniqueID() : 0,
              p.style.background_rgba, root ? 1.f : p.opacity, {}};
  if (!root) std::copy_n(p.affine, 6, stamp.transform.begin());
  stamps.push_back(stamp);
  for (int child : node.children) if (!collect(scene, child, false)) return false;
  return true;
}

void LayerCache::discard(int tag) {
  bytes -= entries.at(tag).bytes;
  entries.erase(tag);
}

bool LayerCache::draw(SkCanvas &canvas, const Scene &scene, int tag, const std::function<void(SkCanvas &)> &paint) {
  const auto &layout = scene.nodes.at(tag).props.layout;
  const auto matrix = canvas.getTotalMatrix();
  float scale = matrix.getMaxScale();
  float width = std::ceil(layout.width * scale), height = std::ceil(layout.height * scale);
  if (!(scale > 0 && width >= 1 && height >= 1 && width <= 4096 && height <= 4096 && width * height <= budget / 4))
    return false;
  if (canvas.quickReject(SkRect::MakeWH(layout.width, layout.height))) return true;
  stamps.clear();
  if (!collect(scene, tag, true)) return false;
  auto it = entries.find(tag);
  if (it == entries.end() || it->second.scale != scale || it->second.content != stamps) {
    if (it != entries.end()) discard(tag);
    if (entries.size() < 128) {
      entries.emplace(tag, Layer{stamps, frame, scale, nullptr});
      candidates.push_back(tag);
    }
    return false;
  }
  auto &layer = it->second;
  layer.lastFrame = frame;
  if (!layer.image) {
    size_t size = size_t(width) * size_t(height) * 4;
    while (bytes + size > budget) {
      auto oldest = entries.end();
      for (auto candidate = entries.begin(); candidate != entries.end(); ++candidate) {
        if (!candidate->second.image || candidate->second.lastFrame == frame) continue;
        if (oldest == entries.end() || candidate->second.lastFrame < oldest->second.lastFrame) oldest = candidate;
      }
      if (oldest == entries.end()) return false;
      discard(oldest->first);
    }
    auto info = SkImageInfo::MakeN32Premul(int(width), int(height), canvas.imageInfo().refColorSpace());
    auto surface = canvas.makeSurface(info);
    if (!surface && !context) surface = SkSurfaces::Raster(info);
    if (!surface) return false;
    auto offscreen = surface->getCanvas();
    offscreen->clear(SK_ColorTRANSPARENT);
    offscreen->scale(scale, scale);
    paint(*offscreen);
    layer.image = surface->makeImageSnapshot();
    if (!layer.image) return false;
    layer.bytes = size;
    bytes += size;
    ++recordings;
  } else {
    ++hits;
  }
  canvas.scale(1 / scale, 1 / scale);
  canvas.drawImage(layer.image, 0, 0, SkSamplingOptions(SkFilterMode::kLinear));
  return true;
}

void LayerCache::end(const Scene &scene, bool partial) {
  std::erase_if(entries, [&](const auto &item) {
    if (item.second.lastFrame == frame || (partial && scene.nodes.contains(item.first))) return false;
    bytes -= item.second.bytes;
    return true;
  });
}
