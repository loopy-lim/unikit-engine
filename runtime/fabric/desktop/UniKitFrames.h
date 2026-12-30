#pragma once

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef void (*UniKitFrameHandler)(int32_t surface, const uint32_t *pixels, size_t width, size_t height);
#if defined(_WIN32) && defined(UNIKIT_FRAME_SOURCE)
#define UNIKIT_FRAME_API __declspec(dllexport)
#elif defined(_WIN32)
#define UNIKIT_FRAME_API __declspec(dllimport)
#else
#define UNIKIT_FRAME_API __attribute__((visibility("default")))
#endif
UNIKIT_FRAME_API void UniKitDesktopSetFrameHandler(UniKitFrameHandler handler);
UNIKIT_FRAME_API void UniKitDesktopSetLayerHandler(UniKitFrameHandler handler);
#undef UNIKIT_FRAME_API

#ifdef __cplusplus
}
#endif
