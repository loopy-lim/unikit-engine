#pragma once
#include "portable/mac.h"

#ifdef UNIKIT_HERMES_CHECK
@compatibility_alias TestView HermesView;
#else
@compatibility_alias TestView DesktopView;
#endif
