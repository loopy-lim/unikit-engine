#import <AppKit/AppKit.h>
#include "fabric_bridge.h"
#include <cmath>
#include <fstream>
#include <jsc/JSCRuntime.h>
#include <yoga/Yoga.h>

namespace jsi = facebook::jsi;
extern "C" void init_commands();

static void load(jsi::Runtime &js, const char *path) {
  std::ifstream input(path);
  if (!input) throw std::runtime_error(path);
  std::string source{std::istreambuf_iterator<char>(input), {}};
  js.evaluateJavaScript(std::make_shared<jsi::StringBuffer>(std::move(source)), path);
}

@interface Counter : NSObject <NSWindowDelegate>
@property(nonatomic) jsi::Runtime *runtime;
@property(nonatomic, strong) NSButton *button;
@property(nonatomic) YGNodeRef root;
@end

@implementation Counter
- (void)press:(NSButton *)sender {
  auto &js = *self.runtime;
  js.global().getPropertyAsFunction(js, "pressCounter").call(js);
}
- (void)layout {
  NSSize size = self.button.superview.bounds.size;
  YGNodeCalculateLayout(self.root, size.width, size.height, YGDirectionLTR);
  YGNodeRef child = YGNodeGetChild(self.root, 0);
  auto height = YGNodeLayoutGetHeight(child);
  self.button.frame = NSMakeRect(YGNodeLayoutGetLeft(child), size.height - YGNodeLayoutGetTop(child) - height,
                                 YGNodeLayoutGetWidth(child), height);
}
- (void)windowDidResize:(NSNotification *)notification {
  if (self.button.superview) [self layout];
}
- (void)windowWillClose:(NSNotification *)notification {
  [NSApp stop:nil];
}
- (void)dealloc {
  YGNodeFreeRecursive(_root);
}
@end

int main(int argc, char **argv) {
  @autoreleasepool {
    if (argc != 3 && argc != 4) return 1;
    [NSApplication sharedApplication];
    if (argc == 4 && !NSScreen.screens.count) {
      fprintf(stderr, "--show requires a macOS graphical session; omit it for the hidden check\n");
      return 1;
    }
    init_commands();
    auto js = facebook::jsc::makeJSCRuntime();
    NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 320, 120)
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable
        backing:NSBackingStoreBuffered defer:NO];
    window.title = @"UniKit Desktop";
    window.releasedWhenClosed = NO;
    window.contentMinSize = NSMakeSize(160, 90);
    Counter *counter = [Counter new];
    window.delegate = counter;
    counter.runtime = js.get();
    counter.button = [NSButton buttonWithTitle:@"" target:counter action:@selector(press:)];
    counter.root = YGNodeNew();
    YGNodeRef child = YGNodeNew();
    YGNodeStyleSetFlexGrow(child, 1);
    YGNodeInsertChild(counter.root, child, 0);
    js->global().setProperty(*js, "addSeven", jsi::Function::createFromHostFunction(
        *js, jsi::PropNameID::forAscii(*js, "addSeven"), 1,
        [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
          double input = count == 1 ? args[0].asNumber() : NAN;
          int32_t output;
          if (std::trunc(input) != input || input < INT32_MIN || input > INT32_MAX ||
              fb_host_add(static_cast<int32_t>(input), &output))
            throw jsi::JSError(rt, "Host command failed");
          return output;
        }));
    js->global().setProperty(*js, "mount", jsi::Function::createFromHostFunction(
        *js, jsi::PropNameID::forAscii(*js, "mount"), 2,
        [counter, window](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
          if (count == 1 && args[0].isNull()) {
            [counter.button removeFromSuperview];
          } else {
            if (count != 2) throw jsi::JSError(rt, "Invalid mount");
            counter.button.title = [NSString stringWithUTF8String:args[0].asString(rt).utf8(rt).c_str()];
            if (!counter.button.superview) [window.contentView addSubview:counter.button];
            YGNodeStyleSetPadding(counter.root, YGEdgeAll, args[1].asNumber());
            [counter layout];
          }
          return jsi::Value::undefined();
        }));
    load(*js, argv[1]);
    load(*js, argv[2]);
    js->global().getPropertyAsFunction(*js, "startCounter").call(*js);
    if (counter.button.superview != window.contentView || ![counter.button.title isEqualToString:@"Result: 28"] ||
        !NSEqualRects(counter.button.frame, NSMakeRect(20, 20, 280, 80))) {
      NSLog(@"Unexpected first mount: %@ %@", counter.button.title, NSStringFromRect(counter.button.frame));
      return 2;
    }
    if (argc == 4) {
      [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
      [window center];
      [window makeKeyAndOrderFront:nil];
      [NSApp run];
    } else {
      [window setContentSize:NSMakeSize(480, 120)];
      if (!NSEqualRects(counter.button.frame, NSMakeRect(20, 20, 440, 80))) {
        NSLog(@"Unexpected resize: %@", NSStringFromRect(counter.button.frame));
        return 3;
      }
      for (NSString *title in @[@"Result: 35", @"Result: 42"]) {
        [counter.button performClick:nil];
        if (![counter.button.title isEqualToString:title]) return 4;
      }
      puts("APPKIT_RESIZE RN_FABRIC_JS JSI_HOST_COMMAND 28 -> 35 -> 42 OK");
    }
    js->global().getPropertyAsFunction(*js, "stopCounter").call(*js);
    if (counter.button.superview) return 5;
    window.delegate = nil;
    [window close];
    puts("UNMOUNT OK");
  }
}
