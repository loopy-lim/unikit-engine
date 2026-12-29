#ifndef UNIKIT_MOBILE_FFI_H
#define UNIKIT_MOBILE_FFI_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct UnikitMobile UnikitMobile;

typedef struct UnikitPixelBuffer {
    const uint32_t *ptr;
    size_t len;
} UnikitPixelBuffer;

UnikitMobile *unikit_mobile_new(uint32_t width, uint32_t height, const char *assets_path, const char *bundle_path);
void unikit_mobile_free(UnikitMobile *mobile);
void unikit_mobile_resize(UnikitMobile *mobile, uint32_t width, uint32_t height);
bool unikit_mobile_handle(UnikitMobile *mobile, const char *json, char **out_event_json, char **out_error);
UnikitPixelBuffer unikit_mobile_pixels(const UnikitMobile *mobile);
void unikit_string_free(char *ptr);

#ifdef __cplusplus
}
#endif

#endif
