#include "host.h"
#include "svg.h"
#include "svg-serialize.h"
#include "fonts.h"
#include <algorithm>
#include <cmath>
#include <deque>
#include <mutex>
#include <string>
#include <unordered_map>
#include <include/core/SkCanvas.h>
#include <include/core/SkImage.h>
#include <include/core/SkMatrix.h>
#include <include/core/SkStream.h>
#include <modules/skresources/include/SkResources.h>
#include <modules/skshaper/utils/FactoryHelpers.h>
#include <modules/svg/include/SkSVGDOM.h>

class SvgImageAsset final : public skresources::ImageAsset {
public:
  explicit SvgImageAsset(sk_sp<SkImage> image) : image_(std::move(image)) {}
  bool isMultiFrame() override { return false; }
  sk_sp<SkImage> getFrame(float) override { return image_; }
private:
  sk_sp<SkImage> image_;
};

class SvgResources final : public skresources::ResourceProvider {
public:
  explicit SvgResources(const Scene &scene) : scene_(scene) {}
  sk_sp<skresources::ImageAsset> loadImageAsset(const char path[], const char name[], const char[]) const override {
    std::string key;
    if (name && *name) key = name;
    else if (path && *path) key = path;
    if (key.empty()) return nullptr;
    auto decoded = scene_.decode(key);
    if (!decoded.image) return nullptr;
    return sk_make_sp<SvgImageAsset>(decoded.image);
  }
private:
  const Scene &scene_;
};

namespace {
sk_sp<SkSVGDOM> parseSvgDom(const Scene &scene, const std::string &xml) {
  static std::mutex mutex;
  static std::unordered_map<std::string, sk_sp<SkSVGDOM>> cache;
  static std::deque<std::string> order;
  std::lock_guard lock(mutex);
  if (auto it = cache.find(xml); it != cache.end()) return it->second;
  auto stream = SkMemoryStream::MakeCopy(xml.data(), xml.size());
  if (!stream) return nullptr;
  auto fonts = platformFonts();
  auto dom = SkSVGDOM::Builder()
      .setFontManager(fonts.manager)
      .setResourceProvider(sk_make_sp<SvgResources>(scene))
      .setTextShapingFactory(SkShapers::BestAvailable())
      .make(*stream);
  if (!dom) return nullptr;
  if (cache.size() >= 32) {
    cache.erase(order.front());
    order.pop_front();
  }
  cache.emplace(xml, dom);
  order.push_back(xml);
  return dom;
}

void paintSvgGeneric(const Scene &scene, SkCanvas &canvas, int tag) {
  auto it = scene.nodes.find(tag);
  if (it == scene.nodes.end() || !it->second.svg) return;
  const auto &root = it->second;
  float w = root.props.layout.width;
  float h = root.props.layout.height;
  if (!(w > 0) || !(h > 0)) return;
  double rootScale = 1.0;
  {
    desktop_svg_xml::MapView rootMap{&root.svg->raw};
    double vbW = desktop_svg_xml::rawNum(rootMap, "vbWidth", 0);
    double vbH = desktop_svg_xml::rawNum(rootMap, "vbHeight", 0);
    if (vbW > 0 && vbH > 0) {
      double sx = w / vbW, sy = h / vbH;
      std::string align;
      desktop_svg_xml::string(rootMap.field("align"), align);
      double meet = 0;
      desktop_svg_xml::number(rootMap.field("meetOrSlice"), meet);
      if (align != "none" && int(meet) != 2) sx = sy = int(meet) == 1 ? std::max(sx, sy) : std::min(sx, sy);
      rootScale = std::max(sx, sy);
    }
  }
  double ancestorScale = canvas.getTotalMatrix().getMaxScale();
  double strokeScale = ancestorScale > 1e-4 && rootScale > 1e-4 ? 1.0 / (ancestorScale * rootScale) : 0.0;
  auto xml = desktop_svg_xml::build(scene, tag, 0, 0, w, h, false, strokeScale);
  if (xml.empty()) return;
  auto dom = parseSvgDom(scene, xml);
  if (!dom) return;
  SkAutoCanvasRestore restore(&canvas, true);
  canvas.clipRect(SkRect::MakeWH(w, h));
  dom->setContainerSize({w, h});
  dom->render(&canvas);
}
}

void Scene::paintSvg(SkCanvas &canvas, int tag) const {
  paintSvgGeneric(*this, canvas, tag);
}
