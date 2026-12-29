#pragma once

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef void (*UniKitFrameHandler)(int32_t surface, const uint32_t *pixels, size_t width, size_t height);
#if defined(_WIN32) && defined(UNIKIT_FRAME_SOURCE)
__declspec(dllexport)
#elif defined(_WIN32)
__declspec(dllimport)
#else
__attribute__((visibility("default")))
#endif
void UniKitDesktopSetFrameHandler(UniKitFrameHandler handler);

#ifdef __cplusplus
}
#endif
