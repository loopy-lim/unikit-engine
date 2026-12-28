#include "mac.h"

namespace {
NSString *string(const std::string &text) {
  return [[NSString alloc] initWithBytes:text.data() length:text.size() encoding:NSUTF8StringEncoding] ?: @"";
}
NSColor *ink(uint32_t rgba) {
  if (!rgba) return NSColor.blackColor;
  return [NSColor colorWithSRGBRed:(rgba >> 24) / 255.0 green:((rgba >> 16) & 255) / 255.0
                             blue:((rgba >> 8) & 255) / 255.0 alpha:(rgba & 255) / 255.0];
}
}

@implementation DesktopView (TextInput)
- (Scene::Node *)inputNode {
  if (!field) return nullptr;
  auto it = host->scene.nodes.find(field.tag);
  if (it == host->scene.nodes.end() || it->second.props.generation != fieldGeneration) return nullptr;
  return &it->second;
}
- (void)sendEdit:(uint32_t)phase {
  auto node = [self inputNode];
  if (!node || updating) return;
  NSTextView *editor = (NSTextView *)field.currentEditor;
  if (phase == 2) {
    composing = editor.hasMarkedText;
    if (composing) return;
  }
  NSString *value = editor ? editor.string : field.stringValue;
  NSRange selection = editor ? editor.selectedRange : NSMakeRange(value.length, 0);
  if (phase == 2) {
    NSUInteger limit = node->props.input_limit;
    if (value.length > limit) {
      NSRange cut = [value rangeOfComposedCharacterSequenceAtIndex:limit];
      value = [value substringToIndex:cut.location];
    }
    if ([value lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > FB_MAX_INPUT_BYTES) value = string(node->text);
    if (![value isEqualToString:editor.string]) {
      updating = true;
      editor.string = value;
      selection = NSMakeRange(MIN(selection.location, value.length), 0);
      editor.selectedRange = selection;
      updating = false;
    }
    if ([value isEqualToString:string(node->text)]) return;
  }
  NSData *data = [value dataUsingEncoding:NSUTF8StringEncoding];
  if (!data) return;
  try {
    std::string text;
    if (data.length) text.assign(static_cast<const char *>(data.bytes), data.length);
    host->edit(field.tag, phase, std::move(text), selection.location, NSMaxRange(selection));
  } catch (const std::exception &e) { [self fail:e.what()]; }
}
- (void)selectionChanged:(NSNotification *)notification {
  if (updating || !field || notification.object != field.currentEditor) return;
  link.paused = NO;
  auto node = [self inputNode];
  NSTextView *editor = notification.object;
  if (editor.hasMarkedText) composing = true;
  else if (node && !composing && [editor.string isEqualToString:string(node->text)]) [self sendEdit:5];
}
- (void)pollComposition {
  if (updating) return;
  NSTextView *editor = (NSTextView *)field.currentEditor;
  if (editor.hasMarkedText) composing = true;
  else if (composing) [self sendEdit:2];
}
- (void)commitComposition {
  NSTextView *editor = (NSTextView *)field.currentEditor;
  if (editor.hasMarkedText) {
    updating = true;
    [editor unmarkText];
    [editor.inputContext discardMarkedText];
    updating = false;
    composing = true;
  }
  if (composing) [self sendEdit:2];
  composing = false;
}
- (void)blurInput {
  if (!field || updating) return;
  [NSNotificationCenter.defaultCenter removeObserver:self name:NSTextViewDidChangeSelectionNotification object:nil];
  [self commitComposition];
  [self sendEdit:4];
  updating = true;
  field.delegate = nil;
  [self.window makeFirstResponder:nil];
  [field removeFromSuperview];
  field = nil;
  updating = false;
}
- (void)syncInput {
  if (updating) return;
  auto &scene = host->scene;
  int tag = scene.focusRequest.value_or(scene.activeInput);
  scene.focusRequest.reset();
  if (field && (tag != field.tag || ![self inputNode])) [self blurInput];
  if (!tag) return;
  auto frame = scene.frame(tag);
  if (!frame || !scene.nodes.at(tag).props.input_limit) {
    [self blurInput];
    return;
  }
  auto &node = scene.nodes.at(tag);
  auto &p = node.props;
  bool secure = p.input_flags & 2;
  if (field && secure != [field isKindOfClass:NSSecureTextField.class]) {
    [self blurInput];
    scene.focusRequest = tag;
    return;
  }
  bool opening = !field;
  updating = true;
  if (opening) {
    field = secure ? [NSSecureTextField new] : [NSTextField new];
    field.tag = tag;
    fieldGeneration = p.generation;
    field.bordered = NO;
    field.drawsBackground = NO;
    field.focusRingType = NSFocusRingTypeNone;
    field.usesSingleLineMode = !(p.input_flags & 1);
    field.delegate = self;
    field.stringValue = string(node.text);
    [self.superview addSubview:field positioned:NSWindowAbove relativeTo:self];
  }
  NSRect box = NSMakeRect(frame->x + p.style.content_x, frame->y + p.style.content_y,
                          std::min(p.style.content_width, frame->width), std::min(p.content_height, frame->height));
  field.frame = [self convertRect:box toView:self.superview];
  if ([(NSTextView *)field.currentEditor hasMarkedText]) {
    composing = true;
    updating = false;
    return;
  }
  field.font = [NSFont systemFontOfSize:p.style.font_size > 0 ? p.style.font_size : 14
                                 weight:p.input_bold ? NSFontWeightBold : NSFontWeightRegular];
  field.textColor = ink(p.style.text_rgba);
  field.placeholderString = string(node.placeholder);
  if (opening) [self.window makeFirstResponder:field];
  NSTextView *editor = (NSTextView *)field.currentEditor;
  if (!editor) {
    field.delegate = nil;
    [field removeFromSuperview];
    field = nil;
    scene.activeInput = 0;
    updating = false;
    return;
  }
  NSString *value = string(node.text);
  if (![editor.string isEqualToString:value]) editor.string = value;
  if (node.start >= 0 && node.end >= node.start && size_t(node.end) <= value.length) {
    NSRange range = NSMakeRange(node.start, node.end - node.start);
    if (!NSEqualRanges(editor.selectedRange, range)) editor.selectedRange = range;
    node.start = node.end = -1;
  } else if (opening) {
    editor.selectedRange = NSMakeRange(value.length, 0);
  }
  updating = false;
  if (opening) {
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(selectionChanged:)
        name:NSTextViewDidChangeSelectionNotification object:editor];
    [self sendEdit:1];
  }
}
- (void)controlTextDidChange:(NSNotification *)notification {
  if (notification.object == field) {
    link.paused = NO;
    [self sendEdit:2];
  }
}
- (void)controlTextDidEndEditing:(NSNotification *)notification {
  if (notification.object == field && !updating) [self blurInput];
}
- (BOOL)control:(NSControl *)control textView:(NSTextView *)editor doCommandBySelector:(SEL)command {
  auto node = [self inputNode];
  if (!node) return NO;
  if (command == @selector(cancelOperation:)) {
    [self blurInput];
    return YES;
  }
  if (command != @selector(insertNewline:)) return NO;
  auto flags = node->props.input_flags;
  [self commitComposition];
  if ((flags & 1) && !(flags & 12)) {
    [editor insertNewlineIgnoringFieldEditor:nil];
  } else {
    [self sendEdit:3];
    if (flags & 8) [self blurInput];
  }
  return YES;
}
@end
