#import "UniKitClayTree.h"
#import "UniKitClayCSS.h"
#import <QuartzCore/QuartzCore.h>

@protocol UKParagraph <NSObject>
@property (nonatomic, readonly) NSAttributedString *attributedText;
@end

static NSDictionary *node(NSInteger tag, NSString *kind, NSString *style, NSDictionary *attrs, NSArray *children) {
  return @{@"tag": @(tag), @"kind": kind, @"style": style, @"attrs": attrs, @"children": children};
}

@implementation UniKitClayTree {
  NSMutableArray<NSValue *> *_rects;
  CGFloat _scale;
  NSInteger _inlineTag;
  NSUInteger _count;
  __weak UIView *_overlay;
}

- (NSArray<NSValue *> *)holes { return _rects; }

- (NSArray *)snapshot:(UIView *)root overlay:(UIView *)overlay scale:(CGFloat)scale {
  _rects = [NSMutableArray new];
  _overlay = overlay;
  _scale = scale;
  _count = 0;
  _inlineTag = 0;
  NSMutableArray *tree = [NSMutableArray new];
  [self append:root parent:overlay children:tree depth:0 alpha:1];
  return tree;
}

- (void)reserve:(NSUInteger)depth {
  if (depth > 60 || ++_count > 8192) [NSException raise:@"UniKitClay" format:@"Fabric scene exceeds the Clay node budget"];
}

- (void)append:(UIView *)view parent:(UIView *)parent children:(NSMutableArray *)children depth:(NSUInteger)depth alpha:(CGFloat)alpha {
  if (view == _overlay || view.hidden) return;
  [self reserve:depth];
  CALayer *layer = view.layer.animationKeys.count ? view.layer.presentationLayer ?: view.layer : view.layer;
  if (layer.opacity * alpha <= 0.001) return;
  BOOL component = [view isKindOfClass:NSClassFromString(@"RCTViewComponentView")];
  if (!component) {
    for (UIView *subview in view.subviews) [self append:subview parent:parent children:children depth:depth + 1 alpha:alpha * layer.opacity];
    return;
  }
  BOOL text = [view isKindOfClass:NSClassFromString(@"RCTParagraphComponentView")];
  static NSSet<NSString *> *containers;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    containers = [NSSet setWithArray:@[@"RCTRootComponentView", @"RCTViewComponentView", @"RCTScrollViewComponentView",
      @"RCTScrollContentViewComponentView", @"RCTSafeAreaViewComponentView", @"RNCSafeAreaProviderComponentView",
      @"RNCSafeAreaViewComponentView", @"RNSScreenView", @"RNSScreenContainerView", @"RNSScreenStackView", @"RNGestureHandlerRootView"]];
  });
  if (!text && ![containers containsObject:NSStringFromClass(view.class)]) {
    CGRect rect = [view convertRect:view.bounds toView:_overlay];
    for (UIView *cursor = view.superview; cursor; cursor = cursor.superview) {
      if (cursor.clipsToBounds) rect = CGRectIntersection(rect, [cursor convertRect:cursor.bounds toView:_overlay]);
    }
    rect = CGRectIntersection(rect, _overlay.bounds);
    if (!CGRectIsEmpty(rect)) [_rects addObject:[NSValue valueWithCGRect:rect]];
    return;
  }
  CGSize size = layer.bounds.size;
  CGRect frame = CGRectMake(layer.position.x - layer.anchorPoint.x * size.width,
      layer.position.y - layer.anchorPoint.y * size.height, size.width, size.height);
  frame = [view.superview convertRect:frame toView:parent];
  NSString *style = UKClayStyle(view, frame, _scale, alpha);
  NSMutableArray *nested = [NSMutableArray new];
  if (text) {
    NSAttributedString *string = [(id<UKParagraph>)view attributedText];
    if (string.length) {
      style = [style stringByAppendingString:UKClayTypography([string attributesAtIndex:0 effectiveRange:nullptr], _scale)];
      if ([string.string rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet].location == NSNotFound &&
          string.size.width <= size.width + 1 / _scale) {
        style = [style stringByAppendingString:@"white-space:nowrap;text-overflow:clip;"];
      }
      [string enumerateAttributesInRange:NSMakeRange(0, string.length) options:0 usingBlock:^(NSDictionary *attrs, NSRange range, BOOL *stop) {
        [self reserve:depth + 2];
        NSDictionary *raw = node(--self->_inlineTag, @"raw-text", @"", @{@"text": [string.string substringWithRange:range]}, @[]);
        if (range.length == string.length) [nested addObject:raw];
        else {
          [self reserve:depth + 1];
          [nested addObject:node(--self->_inlineTag, @"text", UKClayTypography(attrs, self->_scale), @{}, @[raw])];
        }
      }];
    }
  } else {
    NSArray *sorted = [view.subviews sortedArrayWithOptions:NSSortStable usingComparator:^NSComparisonResult(UIView *a, UIView *b) {
      return [@(a.layer.zPosition) compare:@(b.layer.zPosition)];
    }];
    for (UIView *child in sorted) [self append:child parent:view children:nested depth:depth + 1 alpha:1];
  }
  [children addObject:node(view.tag, text ? @"text" : @"view", style, @{}, nested)];
}
@end
