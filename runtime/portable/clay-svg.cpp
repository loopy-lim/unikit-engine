#include "host.h"
#include "svg.h"
#include "svg-serialize.h"
#include <cmath>

std::string claySvg(const Scene &scene, int rootTag, const Scene::Node &, float left, float top, float width, float height) {
  if (!(width > 0 && height > 0 && width <= 4096 && height <= 4096 && width * height <= 8388608))
    throw std::length_error("SVG exceeds pixel budget");
  auto xml = desktop_svg_xml::build(scene, rootTag, left, top, width, height, true);
  if (xml.size() > 1024 * 1024) throw std::length_error("SVG exceeds output budget");
  return xml;
}
