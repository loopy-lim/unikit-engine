#pragma once
#include <include/core/SkFontMgr.h>

struct PlatformFonts {
  sk_sp<SkFontMgr> manager;
  const char *family;
};
PlatformFonts platformFonts();
