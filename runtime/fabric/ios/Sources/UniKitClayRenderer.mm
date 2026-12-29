#import "UniKitClayRenderer.h"
#import "UniKitClayTree.h"
#import "UniKitMobileFFI.h"
#import <QuartzCore/QuartzCore.h>

@implementation UniKitClayRenderer {
  __weak UIView *_overlay;
  CADisplayLink *_link;
  UniKitClayTree *_tree;
  UnikitMobile *_mobile;
  CGSize _pixels;
  NSArray *_lastTree;
  NSArray<NSValue *> *_holes;
  NSUInteger _revision;
  NSTimeInterval _deadline;
  NSTimeInterval _firstFrameDeadline;
  BOOL _announced;
}

- (instancetype)initWithRootView:(UIView *)rootView {
  if ((self = [super init])) {
    _rootView = rootView;
    UIView *surface = rootView.superview;
    UIView *overlay = [[UIView alloc] initWithFrame:surface.bounds];
    overlay.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    overlay.userInteractionEnabled = NO;
    overlay.accessibilityElementsHidden = YES;
    overlay.backgroundColor = UIColor.systemBackgroundColor;
    [surface addSubview:overlay];
    _overlay = overlay;
    _tree = [UniKitClayTree new];
    _link = [CADisplayLink displayLinkWithTarget:self selector:@selector(tick:)];
    [_link addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(terminate:) name:UIApplicationWillTerminateNotification object:nil];
  }
  return self;
}

- (void)terminate:(NSNotification *)notification { [self invalidate]; }

- (void)invalidate {
  [NSNotificationCenter.defaultCenter removeObserver:self];
  [_link invalidate];
  _link = nil;
  [_overlay removeFromSuperview];
  _overlay = nil;
  _rootView = nil;
  _lastTree = nil;
  if (_mobile) {
    unikit_mobile_free(_mobile);
    _mobile = nullptr;
  }
}

- (NSDictionary *)handle:(NSString *)message {
  char *reply = nullptr, *error = nullptr;
  BOOL ok = unikit_mobile_handle(_mobile, message.UTF8String, &reply, &error);
  NSString *failure = error ? [NSString stringWithUTF8String:error] : nil;
  NSData *data = reply ? [NSData dataWithBytes:reply length:strlen(reply)] : nil;
  unikit_string_free(reply);
  unikit_string_free(error);
  if (!ok) [NSException raise:@"UniKitClay" format:@"Renderer failed: %@", failure];
  if (!data.length) return nil;
  NSDictionary *batch = [NSJSONSerialization JSONObjectWithData:data options:0 error:nullptr];
  if (![batch isKindOfClass:NSDictionary.class]) [NSException raise:@"UniKitClay" format:@"Bad renderer reply"];
  return batch;
}

- (void)tick:(CADisplayLink *)link {
  UIView *root = _rootView, *overlay = _overlay;
  if (!root.superview || !overlay || root.superview != overlay.superview) {
    [self invalidate];
    return;
  }
  if (!root.window || CGRectIsEmpty(overlay.bounds)) return;
  CGFloat scale = root.window.screen.scale;
  CGSize size = CGSizeMake(round(overlay.bounds.size.width * scale), round(overlay.bounds.size.height * scale));
  if (size.width < 1 || size.height < 1 || size.width * size.height > 16777216) {
    [NSException raise:@"UniKitClay" format:@"Unsupported pixel dimensions: %@", NSStringFromCGSize(size)];
  }
  if (!_mobile) {
    _mobile = unikit_mobile_new(size.width, size.height, nullptr, NSBundle.mainBundle.bundlePath.UTF8String);
    if (!_mobile) [NSException raise:@"UniKitClay" format:@"Cannot initialize Lynx + Clay"];
    _pixels = size;
    _firstFrameDeadline = link.timestamp + 15;
  }
  if (!_deadline) {
    if (!CGSizeEqualToSize(_pixels, size)) {
      unikit_mobile_resize(_mobile, size.width, size.height);
      _pixels = size;
      _lastTree = nil;
      _holes = nil;
    }
    NSArray *tree = [_tree snapshot:root overlay:overlay scale:scale];
    if (![tree isEqualToArray:_lastTree]) {
      NSDictionary *message = @{@"type": @"commit", @"revision": @(++_revision), @"tree": tree};
      NSData *data = [NSJSONSerialization dataWithJSONObject:message options:0 error:nullptr];
      if (!data) [NSException raise:@"UniKitClay" format:@"Invalid Fabric scene"];
      [self handle:[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]];
      _lastTree = tree;
      _deadline = link.timestamp + 15;
    } else if (![_tree.holes isEqualToArray:_holes]) {
      [self updateMask];
    }
  }
  NSDictionary *batch = [self handle:@"{\"type\":\"tick\"}"];
  for (NSDictionary *event in batch[@"events"]) {
    if ([event[@"type"] isEqual:@"layout"] && [event[@"revision"] unsignedIntegerValue] == _revision) _deadline = 0;
  }
  if ([batch[@"paint"] boolValue] && CGSizeEqualToSize(size, _pixels)) [self presentFrame];
  if (_deadline && link.timestamp > _deadline) [NSException raise:@"UniKitClay" format:@"Fabric layout timed out"];
  if (!_announced && link.timestamp > _firstFrameDeadline) [NSException raise:@"UniKitClay" format:@"Clay did not paint a frame"];
}

- (void)presentFrame {
  const UnikitPixelBuffer pixels = unikit_mobile_pixels(_mobile);
  const size_t width = _pixels.width, height = _pixels.height;
  if (!pixels.ptr || pixels.len != width * height) [NSException raise:@"UniKitClay" format:@"Invalid frame"];
  CFDataRef data = CFDataCreate(kCFAllocatorDefault, (const UInt8 *)pixels.ptr, pixels.len * sizeof(uint32_t));
  CGDataProviderRef provider = CGDataProviderCreateWithCFData(data);
  CGColorSpaceRef colors = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
  CGImageRef image = CGImageCreate(width, height, 8, 32, width * 4, colors,
      (CGBitmapInfo)kCGBitmapByteOrder32Little | (CGBitmapInfo)kCGImageAlphaPremultipliedFirst, provider, nullptr, false, kCGRenderingIntentDefault);
  CGColorSpaceRelease(colors);
  CGDataProviderRelease(provider);
  CFRelease(data);
  if (!image) [NSException raise:@"UniKitClay" format:@"Cannot present Clay frame"];
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  _overlay.layer.contents = (__bridge id)image;
  if (![_tree.holes isEqualToArray:_holes]) [self updateMask];
  [CATransaction commit];
  CGImageRelease(image);
  if (!_announced) {
    fprintf(stderr, "UniKitFabric: Lynx + Clay frame %zux%zu\n", width, height);
    _announced = YES;
  }
}

- (void)updateMask {
  _holes = _tree.holes;
  UIView *overlay = _overlay;
  if (!_holes.count) {
    overlay.layer.mask = nil;
    return;
  }
  UIGraphicsImageRenderer *renderer = [[UIGraphicsImageRenderer alloc] initWithSize:overlay.bounds.size];
  UIImage *image = [renderer imageWithActions:^(UIGraphicsImageRendererContext *context) {
    [context fillRect:overlay.bounds];
    for (NSValue *hole in self->_holes) CGContextClearRect(context.CGContext, hole.CGRectValue);
  }];
  CALayer *mask = [CALayer layer];
  mask.frame = overlay.bounds;
  mask.contents = (__bridge id)image.CGImage;
  overlay.layer.mask = mask;
}
@end
