#pragma once

#import <AppKit/AppKit.h>
#include "UniKitFrames.h"

@interface UniKitAppKitLayer : NSImageView
- (BOOL)presentPixels:(const uint32_t *)pixels width:(size_t)width height:(size_t)height;
@end

@implementation UniKitAppKitLayer
- (instancetype)initWithFrame:(NSRect)frame {
  if ((self = [super initWithFrame:frame])) {
    self.imageScaling = NSImageScaleAxesIndependently;
    self.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    self.accessibilityElement = NO;
  }
  return self;
}

- (NSView *)hitTest:(NSPoint)point { return nil; }
- (BOOL)acceptsFirstResponder { return NO; }

- (BOOL)presentPixels:(const uint32_t *)pixels width:(size_t)width height:(size_t)height {
  if (!NSThread.isMainThread || !pixels || !width || !height || width > 16384 || height > 16384) return NO;
  NSRect bounds = self.bounds;
  NSSize size = [self convertRectToBacking:bounds].size;
  if (fabs(size.width - width) >= 1 || fabs(size.height - height) >= 1) {
    self.image = nil;
    return NO;
  }
  NSData *copy = [NSData dataWithBytes:pixels length:width * height * sizeof(uint32_t)];
  CGDataProviderRef provider = CGDataProviderCreateWithCFData((__bridge CFDataRef)copy);
  if (!provider) return NO;
  CGColorSpaceRef colors = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
  CGImageRef frame = colors ? CGImageCreate(width, height, 8, 32, width * sizeof(uint32_t), colors,
      (CGBitmapInfo)kCGBitmapByteOrder32Little | (CGBitmapInfo)kCGImageAlphaPremultipliedFirst,
      provider, nullptr, false, kCGRenderingIntentDefault) : nullptr;
  if (colors) CGColorSpaceRelease(colors);
  CGDataProviderRelease(provider);
  if (!frame) return NO;
  self.image = [[NSImage alloc] initWithCGImage:frame size:bounds.size];
  CGImageRelease(frame);
  return self.image != nil;
}

- (void)setFrameSize:(NSSize)size {
  if (!NSEqualSizes(size, self.frame.size)) self.image = nil;
  [super setFrameSize:size];
}

- (void)viewDidChangeBackingProperties {
  [super viewDidChangeBackingProperties];
  self.image = nil;
}
@end

namespace unikit {
inline void removeSurfaceLayer(NSView *root) {
  for (NSView *sibling in root.superview.subviews) {
    if ([sibling isKindOfClass:UniKitAppKitLayer.class]) {
      [sibling removeFromSuperview];
      return;
    }
  }
}

struct NativeLayer {
  __weak NSView *root;
  UniKitAppKitLayer *overlay = nil;

  explicit NativeLayer(NSView *view) : root(view) {}
  ~NativeLayer() { detach(); }
  void detach() {
    [overlay removeFromSuperview];
    overlay = nil;
  }

  void present(const uint32_t *pixels, size_t width, size_t height) {
    NSView *view = root;
    NSView *container = view.superview;
    if (!container) return detach();
    if (!overlay) overlay = [[UniKitAppKitLayer alloc] initWithFrame:view.frame];
    if (overlay.superview != container) [container addSubview:overlay positioned:NSWindowAbove relativeTo:view];
    overlay.frame = view.frame;
    if (![overlay presentPixels:pixels width:width height:height]) overlay.image = nil;
  }
};
}
