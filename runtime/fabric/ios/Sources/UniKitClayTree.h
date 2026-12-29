#pragma once
#import <UIKit/UIKit.h>

@interface UniKitClayTree : NSObject
@property (nonatomic, readonly) NSArray<NSValue *> *holes;
- (NSArray *)snapshot:(UIView *)root overlay:(UIView *)overlay scale:(CGFloat)scale;
@end
