#import "UniKitClayCSS.h"
#import <QuartzCore/QuartzCore.h>

static NSString *color(UIColor *value) {
  CGFloat r, g, b, a;
  if (![value getRed:&r green:&g blue:&b alpha:&a]) return nil;
  return [NSString stringWithFormat:@"rgba(%d,%d,%d,%.4f)", (int)round(255 * MIN(1, MAX(0, r))),
      (int)round(255 * MIN(1, MAX(0, g))), (int)round(255 * MIN(1, MAX(0, b))), a];
}

NSString *UKClayStyle(UIView *view, CGRect frame, CGFloat scale, CGFloat alpha) {
  CALayer *layer = view.layer.animationKeys.count ? view.layer.presentationLayer ?: view.layer : view.layer;
  NSMutableString *css = [NSMutableString stringWithFormat:
      @"position:absolute;box-sizing:border-box;left:%.3fpx;top:%.3fpx;width:%.3fpx;height:%.3fpx;",
      frame.origin.x * scale, frame.origin.y * scale, frame.size.width * scale, frame.size.height * scale];
  NSString *background = color([view.backgroundColor resolvedColorWithTraitCollection:view.traitCollection]);
  if (background) [css appendFormat:@"background-color:%@;", background];
  if (layer.opacity * alpha < 1) [css appendFormat:@"opacity:%.4f;", layer.opacity * alpha];
  if (layer.cornerRadius > 0) [css appendFormat:@"border-radius:%.3fpx;", layer.cornerRadius * scale];
  if (layer.borderWidth > 0 && layer.borderColor) {
    [css appendFormat:@"border:%.3fpx solid %@;", layer.borderWidth * scale, color([UIColor colorWithCGColor:layer.borderColor]) ?: @"black"];
  }
  if (view.clipsToBounds || [view isKindOfClass:NSClassFromString(@"RCTScrollViewComponentView")]) {
    [css appendString:@"overflow:hidden;clip-path:inset(0px);"];
  }
  const CATransform3D t = layer.transform;
  if (!CATransform3DIsIdentity(t)) {
    [css appendFormat:@"transform:matrix(%.5f,%.5f,%.5f,%.5f,%.3f,%.3f);", t.m11, t.m12, t.m21, t.m22, t.m41 * scale, t.m42 * scale];
  }
  return css;
}

NSString *UKClayTypography(NSDictionary<NSAttributedStringKey, id> *attrs, CGFloat scale) {
  UIFont *font = attrs[NSFontAttributeName] ?: [UIFont systemFontOfSize:14];
  UIFontDescriptorSymbolicTraits traits = font.fontDescriptor.symbolicTraits;
  NSMutableString *css = [NSMutableString stringWithFormat:@"font-size:%.3fpx;color:%@;", font.pointSize * scale,
      color(attrs[NSForegroundColorAttributeName]) ?: @"black"];
  if (traits & UIFontDescriptorTraitBold) [css appendString:@"font-weight:bold;"];
  if (traits & UIFontDescriptorTraitItalic) [css appendString:@"font-style:italic;"];
  if ([attrs[NSUnderlineStyleAttributeName] integerValue]) [css appendString:@"text-decoration:underline;"];
  else if ([attrs[NSStrikethroughStyleAttributeName] integerValue]) [css appendString:@"text-decoration:line-through;"];
  if (attrs[NSKernAttributeName]) [css appendFormat:@"letter-spacing:%.3fpx;", [attrs[NSKernAttributeName] doubleValue] * scale];
  NSParagraphStyle *paragraph = attrs[NSParagraphStyleAttributeName];
  if (paragraph.alignment == NSTextAlignmentCenter) [css appendString:@"text-align:center;"];
  if (paragraph.alignment == NSTextAlignmentRight) [css appendString:@"text-align:right;"];
  if (paragraph.minimumLineHeight > 0) [css appendFormat:@"line-height:%.3fpx;", paragraph.minimumLineHeight * scale];
  return css;
}
