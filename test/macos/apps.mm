#include "view.h"
#include <include/core/SkBitmap.h>
#include <include/core/SkSurface.h>
#include <stdexcept>

static void require(bool ok, const char *message) {
  if (!ok) throw std::runtime_error(message);
}

@interface AppCheck : TestView {
  double started;
  int stage, keyIndex;
  bool korean;
  bool visible, logo, submittedVisible;
  std::vector<SkColor> before;
}
@end

@implementation AppCheck
- (void)start {
  korean = [self.window.title isEqualToString:@"RiderApp"] && getenv("UNIKIT_TEST_KOREAN");
  result = 1;
  started = CACurrentMediaTime();
  [super start];
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 1400 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
    self->link.paused = NO;
  });
  if (korean) dispatch_async(dispatch_get_main_queue(), ^{
    [NSApp activateIgnoringOtherApps:YES];
    [self.window makeKeyAndOrderFront:nil];
  });
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
    [self fail:"App check timed out"];
  });
}
- (void)paint:(SkSurface *)surface drawable:(id<CAMetalDrawable>)drawable {
  [super paint:surface drawable:drawable];
  if ([self.window.title isEqualToString:@"RiderApp"]) {
    if ((stage != 0 || visible) && stage != 3) return;
    if (CACurrentMediaTime() - started < 1.2) return;
    for (auto &[tag, node] : host->scene.nodes) {
      if (node.props.kind != 6 || host->scene.activeInput == tag) continue;
      auto box = host->scene.frame(tag);
      if (!box) continue;
      float scale = metal.contentsScale;
      SkBitmap pixels;
      pixels.allocN32Pixels(round(box->width * scale), round(box->height * scale));
      require(surface->readPixels(pixels, round(box->x * scale) - drawableBounds.left(),
                                  round(box->y * scale) - drawableBounds.top()), "Metal input readback failed");
      std::vector<SkColor> colors;
      int ink = 0;
      for (int y = 0; y < pixels.height(); ++y) {
        for (int x = 0; x < pixels.width(); ++x) {
          auto c = pixels.getColor(x, y);
          colors.push_back(c);
          ink += SkColorGetR(c) < 120 && SkColorGetG(c) < 120 && SkColorGetB(c) < 120;
        }
      }
      if (stage == 0 && ink <= 20 && CACurrentMediaTime() - started < 4) return;
      require(ink > 20, "No visible destination text");
      if (stage == 0) before = std::move(colors);
      else require(before.size() == colors.size() && before != colors, "Destination pixels did not change");
      bool after = stage == 3;
      [drawable addPresentedHandler:^(id<MTLDrawable> d) {
        if (d.presentedTime > 0) dispatch_async(dispatch_get_main_queue(), ^{
          if (after) self->submittedVisible = true;
          else self->visible = true;
        });
      }];
      return;
    }
    return;
  } else {
    if (visible) return;
    for (auto &[tag, node] : host->scene.nodes) {
      if (!node.image || node.image->width() != 600 || node.image->height() != 600) continue;
      auto box = host->scene.frame(tag);
      if (!box) continue;
      float scale = metal.contentsScale;
      SkBitmap pixels;
      pixels.allocN32Pixels(round(box->width * scale), round(box->height * scale));
      require(surface->readPixels(pixels, round(box->x * scale) - drawableBounds.left(),
                                  round(box->y * scale) - drawableBounds.top()), "Metal logo readback failed");
      int foreground = 0;
      for (int y = 0; y < pixels.height(); ++y) {
        for (int x = 0; x < pixels.width(); ++x) {
          auto c = pixels.getColor(x, y);
          foreground += SkColorGetB(c) > SkColorGetR(c) + 40;
        }
      }
      logo = foreground > 300;
    }
    if (!logo) return;
  }
  [drawable addPresentedHandler:^(id<MTLDrawable> d) {
    if (d.presentedTime > 0) dispatch_async(dispatch_get_main_queue(), ^{ self->visible = true; });
  }];
}
- (void)click:(fb_layout)box {
  auto p = [self convertPoint:NSMakePoint(box.x + box.width / 2, box.y + box.height / 2) toView:nil];
  require([self.window.contentView hitTest:p] == self, "Destination is covered");
  for (auto type : {NSEventTypeLeftMouseDown, NSEventTypeLeftMouseUp}) {
    auto event = [NSEvent mouseEventWithType:type location:p modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime
        windowNumber:self.window.windowNumber context:nil eventNumber:1 clickCount:1 pressure:1];
    if (type == NSEventTypeLeftMouseDown) [self mouseDown:event];
    else [self mouseUp:event];
  }
}
- (void)frame:(CADisplayLink *)sender {
  if ([self.window.title isEqualToString:@"RiderApp"] && !visible && CACurrentMediaTime() - started >= 1.2)
    host->scene.dirty = true;
  [super frame:sender];
  if (CACurrentMediaTime() - started < 1.4 || !visible) return;
  try {
    auto &scene = host->scene;
    auto label = [&](std::string_view text) {
      for (auto &[tag, node] : scene.nodes) if (node.text == text) return true;
      return false;
    };
    if ([self.window.title isEqualToString:@"HelloWorld"]) {
      require(label("Welcome to React Native"), "Welcome heading missing");
      require(logo, "Missing decoded 600x600 React logo or blue Metal pixels");
      require(visible, "No presented logo drawable");
      puts("HelloWorld METAL_PRESENTED METRO_PNG WELCOME OK");
    } else {
      require(visible && !before.empty() && label("Current location"), "Ride screen missing");
      int tag = 0;
      for (auto &[id, node] : scene.nodes) if (node.props.kind == 6) tag = id;
      require(tag != 0, "Missing destination");
      auto &node = scene.nodes.at(tag);
      if (stage == 0) {
        require(node.text == "The High Line", "Wrong initial destination");
        auto box = scene.frame(tag);
        require(box.has_value(), "Destination not visible");
        auto h = scene.hit(box->x + box->width / 2, box->y + box->height / 2);
        require(h && h->tag == tag, "Destination hit test failed");
        [self click:*box];
        ++stage;
        return;
      }
      if (stage == 1) {
        NSTextView *editor = (NSTextView *)field.currentEditor;
        if (!editor || scene.activeInput != tag) return;
        if (korean) {
          require([editor.inputContext.selectedKeyboardInputSource isEqualToString:@"com.apple.inputmethod.Korean.2SetKorean"],
                  "Select the macOS Korean 2-Set input source before running this check");
          if (!keyIndex) [editor selectAll:nil];
          else {
            NSArray *expected = @[@"ㅎ", @"하", @"한", @"한ㄱ", @"한그", @"한글", @"한그", @"한글"];
            require([editor.string isEqualToString:expected[keyIndex - 1]], "Korean composition or backspace failed");
            [self syncInput];
            require([editor.string isEqualToString:expected[keyIndex - 1]], "Fabric interrupted Korean composition");
          }
          const unsigned short codes[] = {5, 40, 1, 15, 46, 3, 51, 3, 36};
          require(NSApp.active && self.window.keyWindow, "IME check requires a key window");
          for (bool down : {true, false}) {
            auto cg = CGEventCreateKeyboardEvent(nullptr, codes[keyIndex], down);
            [NSApp postEvent:[NSEvent eventWithCGEvent:cg] atStart:NO];
            CFRelease(cg);
          }
          if (++keyIndex == std::size(codes)) stage = 3;
          return;
        } else {
          auto mark = [&](NSString *value) {
            [editor setMarkedText:value selectedRange:NSMakeRange(value.length, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
            [self syncInput];
            require(editor.hasMarkedText && [editor.string isEqualToString:value], "Marked text overwritten");
          };
          [editor selectAll:nil];
          mark(@"ㅎ");
          mark(@"한");
          require(!node.edits, "Uncommitted mark sent to React");
          [editor unmarkText];
          [self pollComposition];
          require(node.text == "한" && node.edits == 1, "Unmark did not commit exactly once");
          [editor selectAll:nil];
          mark(@"글");
          [self blurInput];
          require(node.text == "글" && node.edits == 2, "Blur lost the last syllable");
          auto box = scene.frame(tag);
          require(box.has_value(), "Destination missing after blur");
          [self click:*box];
          stage = 4;
          return;
        }
      }
      if (stage == 4) {
        NSTextView *editor = (NSTextView *)field.currentEditor;
        if (!editor || scene.activeInput != tag) return;
        [editor selectAll:nil];
        [editor insertText:@"서울역" replacementRange:editor.selectedRange];
        [editor insertText:@" 🚆" replacementRange:editor.selectedRange];
        stage = 2;
        return;
      }
      if (!node.edits || node.props.event_count != node.edits || (korean && field)) return;
      require(node.text == (korean ? "한글" : "서울역 🚆"), "Controlled value did not round-trip");
      if (stage == 2) {
        [(NSTextView *)field.currentEditor doCommandBySelector:@selector(insertNewline:)];
        ++stage;
        return;
      }
      if (field || scene.activeInput || !submittedVisible) return;
      puts(korean ? "RiderApp KOREAN_2SET COMPOSE BACKSPACE RETURN CONTROLLED BLUR METAL_PRESENTED OK"
                  : "RiderApp METAL_PRESENTED DESTINATION MARKED_TEXT UNMARK FOCUS UNICODE CHANGE RETURN BLUR PIXELS_CHANGED OK");
    }
    result = 0;
    [self finish];
  } catch (const std::exception &e) { [self fail:e.what()]; }
}
@end

#ifndef UNIKIT_APP_CHECK
int main(int argc, char **argv) {
  return runMacApp(argc, argv, AppCheck.class);
}
#endif
