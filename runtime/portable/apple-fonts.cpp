#include "fonts.h"
#include <include/ports/SkFontMgr_mac_ct.h>

PlatformFonts platformFonts() {
  return {SkFontMgr_New_CoreText(nullptr), "Helvetica Neue"};
}
