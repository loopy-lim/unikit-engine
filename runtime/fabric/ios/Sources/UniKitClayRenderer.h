#pragma once
#import <UIKit/UIKit.h>

@interface UniKitClayRenderer : NSObject
@property (nonatomic, weak, readonly) UIView *rootView;
- (instancetype)initWithRootView:(UIView *)rootView;
- (void)invalidate;
@end
