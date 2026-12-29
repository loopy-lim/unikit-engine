#import "UniKitClayRenderer.h"

@interface UniKitClayMountHook : NSObject
@end

@implementation UniKitClayMountHook
+ (void)load {
  [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(contentAppeared:)
      name:@"RCTContentDidAppearNotification" object:nil];
}

+ (void)contentAppeared:(NSNotification *)notification {
  UIView *root = notification.object;
  if (![root isKindOfClass:NSClassFromString(@"RCTRootComponentView")] || !root.superview) return;
  static UniKitClayRenderer *renderer;
  if (renderer.rootView != root && renderer.rootView.window) {
    [NSException raise:@"UniKitClay" format:@"Only one active Fabric surface is supported"];
  }
  [renderer invalidate];
  renderer = [[UniKitClayRenderer alloc] initWithRootView:root];
}
@end
