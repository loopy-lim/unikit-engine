#ifndef UNIKIT_IOS_BRIDGE_H
#define UNIKIT_IOS_BRIDGE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __OBJC__
#import <UIKit/UIKit.h>

static inline void unikit_announce(NSString * _Nonnull text, bool queue, NSString * _Nullable priority) {
    NSMutableDictionary *attributes = [NSMutableDictionary dictionary];
    if (queue) attributes[UIAccessibilitySpeechAttributeQueueAnnouncement] = @YES;
    if ([priority isEqualToString:@"low"]) attributes[UIAccessibilitySpeechAttributeAnnouncementPriority] = UIAccessibilityPriorityLow;
    if ([priority isEqualToString:@"default"]) attributes[UIAccessibilitySpeechAttributeAnnouncementPriority] = UIAccessibilityPriorityDefault;
    if ([priority isEqualToString:@"high"]) attributes[UIAccessibilitySpeechAttributeAnnouncementPriority] = UIAccessibilityPriorityHigh;
    UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification,
        [[NSAttributedString alloc] initWithString:text attributes:attributes]);
}
#endif

typedef struct UnikitMobile UnikitMobile;

typedef struct UnikitPixelBuffer {
    const uint32_t *ptr;
    size_t len;
} UnikitPixelBuffer;

UnikitMobile *unikit_mobile_new(uint32_t width, uint32_t height, const char *assets_path, const char *bundle_path);
void unikit_mobile_free(UnikitMobile *mobile);
void unikit_mobile_resize(UnikitMobile *mobile, uint32_t width, uint32_t height);
bool unikit_mobile_handle(
    UnikitMobile *mobile,
    const char *json,
    char **out_event_json,
    char **out_error
);
UnikitPixelBuffer unikit_mobile_pixels(const UnikitMobile *mobile);
void unikit_string_free(char *ptr);

#endif
