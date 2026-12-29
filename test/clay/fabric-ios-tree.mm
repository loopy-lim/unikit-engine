#import <UIKit/UIKit.h>
#import "UniKitClayTree.h"

@interface RCTViewComponentView : UIView
@end
@implementation RCTViewComponentView
@end
@interface RCTRootComponentView : RCTViewComponentView
@end
@implementation RCTRootComponentView
@end
@interface RCTParagraphComponentView : RCTViewComponentView
@property (nonatomic, copy) NSAttributedString *attributedText;
@end
@implementation RCTParagraphComponentView
@end
@interface RCTScrollViewComponentView : RCTViewComponentView
@end
@implementation RCTScrollViewComponentView
@end
@interface Editor : RCTViewComponentView
@end
@implementation Editor
@end

static void check(BOOL passed, NSString *message) {
  if (!passed) {
    fprintf(stderr, "%s\n", message.UTF8String);
    exit(1);
  }
}

int main() {
  @autoreleasepool {
    CGRect bounds = CGRectMake(0, 0, 360, 640);
    UIView *surface = [[UIView alloc] initWithFrame:bounds];
    RCTRootComponentView *root = [[RCTRootComponentView alloc] initWithFrame:bounds];
    root.tag = 1;
    [surface addSubview:root];
    UIView *overlay = [[UIView alloc] initWithFrame:bounds];
    [surface addSubview:overlay];
    RCTScrollViewComponentView *container = [[RCTScrollViewComponentView alloc] initWithFrame:CGRectMake(0, 50, 360, 300)];
    container.tag = 2;
    [root addSubview:container];
    UIScrollView *scroll = [[UIScrollView alloc] initWithFrame:container.bounds];
    scroll.contentSize = CGSizeMake(360, 900);
    [container addSubview:scroll];
    RCTParagraphComponentView *label = [[RCTParagraphComponentView alloc] initWithFrame:CGRectMake(4, 80, 150, 40)];
    label.tag = 3;
    label.backgroundColor = UIColor.blueColor;
    NSMutableAttributedString *text = [[NSMutableAttributedString alloc] initWithString:@"서울 RN"];
    [text addAttribute:NSForegroundColorAttributeName value:UIColor.redColor range:NSMakeRange(3, 2)];
    label.attributedText = text;
    [scroll addSubview:label];
    Editor *editor = [[Editor alloc] initWithFrame:CGRectMake(10, 0, 120, 60)];
    [scroll addSubview:editor];
    UITextField *field = [[UITextField alloc] initWithFrame:editor.bounds];
    field.secureTextEntry = YES;
    field.text = @"never-serialize";
    [editor addSubview:field];
    UniKitClayTree *builder = [UniKitClayTree new];
    NSArray *initial = [builder snapshot:root overlay:overlay scale:2];
    check([initial isEqual:[builder snapshot:root overlay:overlay scale:2]], @"static hierarchy changed");
    scroll.contentOffset = CGPointMake(0, 25);
    label.alpha = 0.5;
    NSArray *tree = [builder snapshot:root overlay:overlay scale:2];
    NSDictionary *clip = tree[0][@"children"][0];
    NSDictionary *paragraph = clip[@"children"][0];
    check([clip[@"style"] containsString:@"overflow:hidden"], @"missing clip");
    check([paragraph[@"kind"] isEqual:@"text"] && [paragraph[@"style"] containsString:@"top:110.000px"] &&
        [paragraph[@"style"] containsString:@"opacity:0.5000"], @"incorrect text coordinates or opacity");
    check([paragraph[@"children"][1][@"style"] containsString:@"rgba(255,0,0,"], @"missing second run color");
    check([paragraph[@"children"][0][@"children"][0][@"attrs"][@"text"] isEqual:@"서울 "], @"wrong text run");
    check(builder.holes.count == 1 && CGRectEqualToRect(builder.holes.firstObject.CGRectValue, CGRectMake(10, 50, 120, 35)), @"editor clip");
    NSData *data = [NSJSONSerialization dataWithJSONObject:tree options:0 error:nullptr];
    check(data && ![[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] containsString:field.text], @"leaked field");
    check([paragraph[@"style"] containsString:@"white-space:nowrap"], @"single line may wrap in Clay");
    for (NSString *value in @[@"first\nsecond", @"This very long paragraph needs to wrap across multiple lines"]) {
      label.attributedText = [[NSAttributedString alloc] initWithString:value];
      NSArray *wrapped = [builder snapshot:root overlay:overlay scale:2];
      check(![wrapped[0][@"children"][0][@"children"][0][@"style"] containsString:@"white-space:nowrap"], @"lost line break");
    }
    editor.hidden = YES;
    [builder snapshot:root overlay:overlay scale:2];
    check(builder.holes.count == 0, @"stale native widget");
    puts("UIKit mounted-tree fixture: text runs, scale, opacity, scroll clipping, secure native widget OK");
  }
  return 0;
}
