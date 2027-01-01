#pragma once
#include "desktop-svg.h"

struct SvgNode {
  facebook::react::ComponentHandle handle;
  std::shared_ptr<const facebook::react::Props> props;
  std::string xmlTag;
  std::shared_ptr<const facebook::react::SvgRawMap> raw;
};
