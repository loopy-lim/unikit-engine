use super::{Canvas, Color, Node, Paint, Rect, color};
use skia_safe::textlayout::{RectHeightStyle, RectWidthStyle};
use std::ops::Range;
#[cfg(any(feature = "runtime", test))]
use unicode_segmentation::UnicodeSegmentation;

#[cfg(any(feature = "runtime", test))]
mod history;
mod layout;

pub(super) const MAX_INPUT_BYTES: usize = 1_048_576;
const MULTILINE: u32 = 1;
const SECURE: u32 = 2;

#[derive(Clone, Copy, Default, PartialEq)]
enum Group {
    #[default]
    Separate,
    #[cfg(any(feature = "runtime", test))]
    Type,
    #[cfg(feature = "runtime")]
    Backspace,
    #[cfg(feature = "runtime")]
    Delete,
}

#[derive(Clone, Default)]
pub(super) struct Editor {
    group: Group,
    #[cfg(any(feature = "runtime", test))]
    history: Option<std::sync::Arc<history::History>>,
    anchor: usize,
    head: usize,
    preedit: String,
    marked_cursor: Option<usize>,
    shift: std::cell::Cell<f32>,
    rise: std::cell::Cell<f32>,
    loose: std::cell::Cell<bool>,
    wrapped: bool,
    goal: Option<f32>,
}

impl Editor {
    pub(super) fn at(head: usize) -> Self {
        Self {
            anchor: head,
            head,
            ..Self::default()
        }
    }
    pub(super) fn clear_preedit(&mut self) {
        self.preedit.clear();
        self.marked_cursor = None;
        self.group = Group::Separate;
        self.wrapped = false;
        self.goal = None;
        self.loose.set(false);
    }
    fn range(&self) -> Range<usize> {
        self.anchor.min(self.head)..self.anchor.max(self.head)
    }
    #[cfg(any(feature = "runtime", test))]
    pub(super) fn selection(&self, text: &str) -> (i32, i32) {
        let range = self.range();
        let start = text[..range.start].encode_utf16().count() as i32;
        (start, start + text[range].encode_utf16().count() as i32)
    }
    #[cfg(any(feature = "runtime", test))]
    fn select(&mut self, head: usize, extend: bool) {
        self.group = Group::Separate;
        self.head = head;
        if !extend {
            self.anchor = head;
        }
        self.wrapped = false;
        self.goal = None;
        self.loose.set(false);
    }
}

impl Node {
    pub(super) fn set_input_text(&mut self, text: &str) {
        let normalized;
        let value = if self.multiline() {
            if text.contains('\r') {
                normalized = text.replace("\r\n", "\n").replace('\r', "\n");
                &normalized
            } else {
                text
            }
        } else if text.contains(['\r', '\n', '\u{2028}', '\u{2029}']) {
            normalized = text.replace(['\r', '\n', '\u{2028}', '\u{2029}'], "");
            &normalized
        } else {
            text
        };
        if self.text != value {
            self.text = value.to_owned();
            self.editor = Editor::at(value.len());
        }
    }
    pub(super) fn draw_input(&self, c: &Canvas, bounds: Rect, focused: bool) {
        let s = self.data.style;
        let line = self.line();
        let multiline = !line.rows.is_empty();
        self.editor.shift.set(s.content_x - line.origin);
        self.editor.rise.set(line.rise);
        let mut paint = Paint::default();
        c.clip_rect(bounds, None, true);
        c.clip_rect(
            if multiline {
                Rect::from_xywh(
                    s.content_x,
                    s.content_y,
                    s.content_width,
                    self.data.content_height,
                )
            } else {
                Rect::from_xywh(s.content_x, 0., s.content_width, bounds.height())
            },
            None,
            true,
        );
        c.translate((line.origin, s.content_y - line.rise));
        if focused && !line.marked.is_empty() {
            for b in line.paragraph.get_rects_for_range(
                line.marked,
                RectHeightStyle::Max,
                RectWidthStyle::Tight,
            ) {
                if self.editor.preedit.is_empty() {
                    c.draw_rect(b.rect, paint.set_color(Color::from_argb(100, 65, 145, 255)));
                } else {
                    c.draw_line(
                        (b.rect.left, b.rect.bottom - 1.),
                        (b.rect.right, b.rect.bottom - 1.),
                        paint.set_color(color(s.foreground)),
                    );
                }
            }
        }
        line.paragraph.paint(c, (0., 0.));
        if focused && (self.editor.preedit.is_empty() || self.editor.marked_cursor.is_some()) {
            c.draw_line(
                (line.caret.left, line.caret.top),
                (line.caret.left, line.caret.bottom),
                paint.set_color(color(s.foreground)).set_stroke_width(1.),
            );
        }
    }
    #[cfg(any(feature = "runtime", test))]
    fn replace(&mut self, range: Range<usize>, value: &str) -> bool {
        self.replace_grouped(range, value, Group::Separate)
    }
    #[cfg(any(feature = "runtime", test))]
    fn replace_grouped(&mut self, range: Range<usize>, value: &str, group: Group) -> bool {
        let multiline = self.multiline();
        let normalized;
        let value = if multiline && value.contains('\r') {
            normalized = value.replace("\r\n", "\n").replace('\r', "\n");
            normalized.as_str()
        } else {
            value
        };
        if self.text.len() - range.len() + value.len() > MAX_INPUT_BYTES
            || value.chars().any(|c| match c {
                '\n' => !multiline,
                '\u{2028}' | '\u{2029}' => true,
                _ => c.is_control(),
            })
        {
            return false;
        }
        let inserted = value.encode_utf16().count();
        let removed = self.text[range.clone()].encode_utf16().count();
        if inserted >= removed
            && self.text.encode_utf16().count() - removed + inserted
                > self.data.input_limit as usize
        {
            return false;
        }
        let starts_space = group == Group::Type
            && value.starts_with(char::is_whitespace)
            && !self.text[..range.start].ends_with(char::is_whitespace);
        if &self.text[range.clone()] != value
            && (group == Group::Separate || self.editor.group != group || starts_space)
        {
            self.remember();
        }
        let pos = range.start + value.len();
        self.text.replace_range(range, value);
        let head = self
            .text
            .grapheme_indices(true)
            .map(|(i, _)| i)
            .find(|&i| i >= pos)
            .unwrap_or(self.text.len());
        self.editor.clear_preedit();
        self.editor.group = group;
        self.editor.anchor = head;
        self.editor.head = head;
        true
    }
}

#[cfg(feature = "runtime")]
pub(super) fn byte_at(text: &str, units: usize) -> usize {
    let mut remaining = units;
    for (i, grapheme) in text.grapheme_indices(true) {
        let Some(next) = remaining.checked_sub(grapheme.encode_utf16().count()) else {
            return i;
        };
        remaining = next;
    }
    text.len()
}

#[cfg(feature = "runtime")]
mod runtime {
    use super::*;
    use crate::scene::{Input, Scene};
    use winit::{
        event::{Ime, KeyEvent},
        keyboard::{Key, ModifiersState, NamedKey},
    };

    const BACKSPACE: &str = "";
    const ENTER: &str = "\n";
    const SUBMIT: u32 = 4;
    const BLUR_SUBMIT: u32 = 8;

    impl Scene {
        pub(crate) fn active(&self) -> Option<i32> {
            self.nodes
                .iter()
                .find_map(|(&tag, n)| (n.focused && n.data.kind == 6).then_some(tag))
        }
        pub(crate) fn ime_target(&self) -> Option<i32> {
            self.active()
                .filter(|tag| !self.has_menu() && !self.has_alert() && !self.nodes[tag].secure())
        }
        pub(crate) fn set_text(&mut self, cmd: crate::scene::TextCommand) -> bool {
            let Some(n) = self.nodes.get_mut(&cmd.tag) else {
                return false;
            };
            if self.epoch != cmd.epoch
                || n.data.generation != cmd.generation
                || n.data.kind != 6
                || n.data.event_count != cmd.count
            {
                return false;
            }
            if let Some(value) = cmd.value {
                n.set_input_text(&value);
            }
            if cmd.start >= 0 && cmd.end >= cmd.start {
                let start = byte_at(&n.text, cmd.start as usize);
                let end = byte_at(&n.text, cmd.end as usize);
                if n.editor.range() != (start..end) {
                    n.editor.clear_preedit();
                    n.editor.anchor = start;
                    n.editor.head = end;
                }
            }
            true
        }
        pub(crate) fn ime_area(&self, tag: i32) -> Option<(f32, f32, f32)> {
            let mut n = self.nodes.get(&tag)?;
            let line = n.line();
            let height = line.caret.bottom - line.caret.top;
            let mut point = skia_safe::Point::new(
                line.origin + line.caret.left,
                n.data.style.content_y + line.caret.top - line.rise,
            );
            loop {
                if n.data.kind == 9 {
                    break;
                }
                let (dx, dy) = n.axis(n.scroll);
                point.x -= dx;
                point.y -= dy;
                point = n.matrix().map_point(point);
                let Some(parent) = n.parent else { break };
                n = self.nodes.get(&parent)?;
            }
            Some((point.x, point.y, height))
        }
        fn changed(&mut self, tag: i32) -> Result<bool, &'static str> {
            let count = &mut self.nodes.get_mut(&tag).unwrap().data.event_count;
            *count = count.checked_add(1).ok_or("Edit count overflow")?;
            self.notify_edit(tag, 2)?;
            Ok(true)
        }
        fn key_press(&self, tag: i32, text: &str) -> Result<(), &'static str> {
            self.send_edit(tag, 6, text, (0, 0))
        }
        pub(crate) fn composing(&self) -> bool {
            self.active()
                .is_some_and(|tag| !self.nodes[&tag].editor.preedit.is_empty())
        }
        pub(crate) fn point_selection(
            &mut self,
            input: Input,
            extend: bool,
            pressing: bool,
        ) -> Result<bool, &'static str> {
            if !self.current(input) {
                return Ok(false);
            }
            if self.nodes[&input.tag].data.selectable != 0 {
                return Ok(self.select_paragraph(input, extend, pressing));
            }
            if self.active() != Some(input.tag) {
                return Ok(false);
            }
            let n = self.nodes.get_mut(&input.tag).unwrap();
            if !pressing && !n.editor.preedit.is_empty() {
                return Ok(false);
            }
            let line = n.line();
            let origin = n.data.style.content_x - n.editor.shift.get();
            let (mut index, wrapped) = if line.rows.is_empty() {
                (
                    line.paragraph
                        .get_glyph_position_at_coordinate((input.local_x - origin, 0.))
                        .position
                        .max(0) as usize,
                    false,
                )
            } else {
                line.hit(
                    input.local_x - origin,
                    input.local_y - n.data.style.content_y + n.editor.rise.get(),
                )
            };
            if !n.editor.preedit.is_empty() {
                let (_, end) = n.editor.selection(&n.text);
                if index >= line.marked.end {
                    index = index - line.marked.end + end as usize;
                } else {
                    index = index.min(line.marked.start);
                }
                n.editor.clear_preedit();
            }
            let pos = byte_at(&n.text, index);
            if pressing {
                n.editor.group = Group::Separate;
            }
            if pos == n.editor.head && (extend || n.editor.range().is_empty()) {
                if n.editor.wrapped == wrapped {
                    return Ok(false);
                }
                n.editor.wrapped = wrapped;
                return Ok(true);
            }
            n.editor.select(pos, extend);
            n.editor.wrapped = wrapped;
            self.notify_edit(input.tag, 5)?;
            Ok(true)
        }
        pub(crate) fn ime(&mut self, event: Ime) -> Result<bool, &'static str> {
            let Some(tag) = self.ime_target() else {
                return Ok(false);
            };
            let n = self.nodes.get_mut(&tag).unwrap();
            n.editor.clear_preedit();
            match event {
                Ime::Preedit(text, cursor)
                    if text.len() <= MAX_INPUT_BYTES && !text.chars().any(char::is_control) =>
                {
                    n.editor.marked_cursor =
                        cursor.map(|(i, _)| i).filter(|&i| text.is_char_boundary(i));
                    n.editor.preedit = text;
                }
                Ime::Commit(text) if !text.is_empty() && n.replace(n.editor.range(), &text) => {
                    return self.changed(tag);
                }
                _ => {}
            }
            Ok(true)
        }
        pub(crate) fn edit(
            &mut self,
            key: &KeyEvent,
            mods: ModifiersState,
            clipboard: &mut Option<arboard::Clipboard>,
        ) -> Result<bool, &'static str> {
            let Some(tag) = self.active() else {
                return Ok(false);
            };
            let n = self.nodes.get_mut(&tag).unwrap();
            if !n.editor.preedit.is_empty() || mods.super_key() {
                return Ok(false);
            }
            let secure = n.secure();
            if secure {
                n.editor.history = None;
            }
            let multiline = n.multiline();
            let flags = n.data.input_flags;
            let submit_only = flags & SUBMIT != 0;
            let submits = flags & (SUBMIT | BLUR_SUBMIT) != 0;
            let layout = multiline.then(|| n.line());
            let range = n.editor.range();
            let head = n.editor.head;
            let shift = mods.shift_key();
            let control = mods.control_key() && !mods.alt_key();
            let prev = || {
                if control && !secure {
                    return history::word_edge(&n.text, head, false);
                }
                n.text[..head]
                    .grapheme_indices(true)
                    .next_back()
                    .map_or(0, |(i, _)| i)
            };
            let next = || {
                if control && !secure {
                    history::word_edge(&n.text, head, true)
                } else {
                    head + n.text[head..].graphemes(true).next().map_or(0, str::len)
                }
            };
            let mut target = range.clone();
            let mut group = Group::Separate;
            let paste;
            let insert = if let Key::Character(ch) = &key.logical_key
                && control
            {
                match ch.to_ascii_lowercase().as_str() {
                    op @ ("z" | "y") => {
                        if !secure && n.restore(op == "y" || shift) {
                            return self.changed(tag);
                        }
                        return Ok(false);
                    }
                    "a" => {
                        n.editor.anchor = 0;
                        n.editor.select(n.text.len(), true);
                        None
                    }
                    "v" => {
                        let Some(text) = crate::clipboard::read().filter(|s| !s.is_empty()) else {
                            return Ok(false);
                        };
                        paste = text;
                        Some(paste.as_str())
                    }
                    op @ ("c" | "x") => {
                        if secure || range.is_empty() {
                            return Ok(false);
                        }
                        if clipboard.is_none() {
                            *clipboard = arboard::Clipboard::new().ok();
                        }
                        let Some(cb) = clipboard else {
                            crate::diagnostics::line(format_args!("Clipboard unavailable"));
                            return Ok(false);
                        };
                        if range.is_empty() || cb.set_text(&n.text[range]).is_err() || op == "c" {
                            return Ok(false);
                        }
                        Some("")
                    }
                    _ => return Ok(false),
                }
            } else {
                use NamedKey::*;
                match key.logical_key {
                    Key::Named(Enter) if !control => {
                        self.key_press(tag, ENTER)?;
                        if multiline && (shift || !submits) {
                            if range.is_empty() {
                                group = Group::Type;
                            }
                            Some(ENTER)
                        } else {
                            self.notify_edit(tag, 3)?;
                            if !submit_only {
                                self.focus(None)?;
                            }
                            return Ok(true);
                        }
                    }
                    Key::Named(k @ (Home | End | ArrowLeft | ArrowRight)) => {
                        let sticky = n.editor.wrapped;
                        let (pos, wrapped) = match k {
                            Home => match &layout {
                                Some(l) if !control => (
                                    byte_at(
                                        &n.text,
                                        l.home(n.text[..head].encode_utf16().count(), sticky),
                                    ),
                                    false,
                                ),
                                _ => (0, false),
                            },
                            End => match &layout {
                                Some(l) if !control => {
                                    let (pos, wrapped) =
                                        l.end(n.text[..head].encode_utf16().count(), sticky);
                                    (byte_at(&n.text, pos), wrapped)
                                }
                                _ => (n.text.len(), false),
                            },
                            ArrowLeft if !shift && !control && !range.is_empty() => {
                                (range.start, false)
                            }
                            ArrowRight if !shift && !control && !range.is_empty() => {
                                (range.end, false)
                            }
                            ArrowLeft => (prev(), false),
                            _ => (next(), false),
                        };
                        n.editor.select(pos, shift);
                        n.editor.wrapped = wrapped;
                        None
                    }
                    Key::Named(k @ (ArrowUp | ArrowDown)) if multiline && !control => {
                        let (pos, wrapped, goal) = match &layout {
                            Some(l) => {
                                let (pos, wrapped, goal) = l.vertical(
                                    n.text[..head].encode_utf16().count(),
                                    n.editor.wrapped,
                                    n.editor.goal,
                                    k == ArrowDown,
                                );
                                (byte_at(&n.text, pos), wrapped, goal)
                            }
                            None => (head, false, None),
                        };
                        n.editor.select(pos, shift);
                        n.editor.wrapped = wrapped;
                        n.editor.goal = goal;
                        None
                    }
                    Key::Named(k @ (Backspace | Delete)) => {
                        if target.is_empty() {
                            if !control {
                                group = if k == Backspace {
                                    Group::Backspace
                                } else {
                                    Group::Delete
                                };
                            }
                            if k == Backspace {
                                target.start = if control && shift { 0 } else { prev() }
                            } else {
                                target.end = if control && shift {
                                    n.text.len()
                                } else {
                                    next()
                                };
                            }
                        }
                        if k == Backspace {
                            self.key_press(tag, BACKSPACE)?;
                        }
                        if target.is_empty() {
                            return Ok(k == Backspace);
                        }
                        Some("")
                    }
                    _ if control => return Ok(false),
                    _ => {
                        let Some(text) = key.text.as_deref().filter(|t| {
                            !t.is_empty()
                                && !t
                                    .chars()
                                    .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
                        }) else {
                            return Ok(false);
                        };
                        if range.is_empty() {
                            group = Group::Type;
                        }
                        self.key_press(tag, text)?;
                        Some(text)
                    }
                }
            };
            if let Some(value) = insert {
                if !self
                    .nodes
                    .get_mut(&tag)
                    .unwrap()
                    .replace_grouped(target, value, group)
                {
                    return Ok(false);
                }
                self.changed(tag)
            } else {
                self.notify_edit(tag, 5)?;
                Ok(true)
            }
        }
    }

    impl Node {
        pub(crate) fn scroll_input(&mut self, remaining: &mut f32) -> Option<f32> {
            if !self.multiline() || !remaining.is_finite() {
                return None;
            }
            let line = self.line();
            let before = line.rise;
            let limit = (line.paragraph.height() - self.data.content_height).max(0.);
            let after = (before + *remaining).clamp(0., limit);
            if after == before {
                return None;
            }
            self.editor.loose.set(true);
            self.editor.rise.set(after);
            self.editor
                .shift
                .set(self.data.style.content_x - line.origin);
            *remaining -= after - before;
            Some(after)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn typing_groups_break_at_spaces_and_caret_moves() {
        let mut n = Node::default();
        n.data.input_limit = 20;
        for value in ["a", "b", " ", "한", "글"] {
            assert!(n.replace_grouped(n.editor.range(), value, Group::Type));
        }
        n.editor.select(0, false);
        assert!(n.replace_grouped(0..0, "x", Group::Type));
        for previous in ["ab 한글", "ab", ""] {
            assert!(n.restore(false));
            assert_eq!(n.text, previous);
        }
        assert!(!n.restore(false));
    }

    #[test]
    fn replacement_limits_and_offsets() {
        let mut n = Node::default();
        n.data.input_limit = 5;
        assert!(n.replace(0..0, "한😀e\u{301}"));
        assert_eq!(n.editor.selection(&n.text), (5, 5));
        assert!(!n.replace(0..0, "!"));
        n.editor.anchor = 3;
        assert_eq!(n.editor.selection(&n.text), (1, 5));
        assert!(!n.replace(n.editor.range(), "\n"));
        assert!(n.replace(n.editor.range(), "글"));
        assert_eq!(n.text, "한글");
        assert_eq!(n.editor.selection(&n.text), (2, 2));
        n.data.input_limit = 5;
        assert!(n.replace(0..n.text.len(), "abcde"));
        n.data.input_limit = 2;
        assert!(n.replace(4..5, ""));
        assert_eq!(n.text, "abcd");
        assert!(!n.replace(4..4, "e"));
    }

    #[test]
    fn multiline_keeps_newlines_and_normalizes_breaks() {
        let mut n = Node::default();
        n.data.input_limit = 5;
        assert!(!n.replace(0..0, "a\nb"));
        n.data.input_flags = MULTILINE;
        assert!(!n.replace(0..0, "a\tb"));
        assert!(!n.replace(0..0, "a\u{2028}b"));
        assert!(n.replace(0..0, "a\r\nb\rc"));
        assert_eq!(n.text, "a\nb\nc");
        assert_eq!(n.editor.selection(&n.text), (5, 5));
        assert!(!n.replace(5..5, "\n"));
        n.data.input_limit = 8;
        for value in ["a", "\n", "b"] {
            assert!(n.replace_grouped(n.editor.range(), value, Group::Type));
        }
        assert_eq!(n.text, "a\nb\nca\nb");
        assert_eq!(n.editor.selection(&n.text), (8, 8));
        for (previous, selection) in [("a\nb\nca", 6), ("a\nb\nc", 5), ("", 0)] {
            assert!(n.restore(false));
            assert_eq!(n.text, previous);
            assert_eq!(n.editor.selection(&n.text), (selection, selection));
        }
        assert!(!n.restore(false));
    }

    #[test]
    fn secure_inputs_mask_the_display_and_keep_no_history() {
        let mut n = Node::default();
        n.data.input_flags = SECURE;
        n.data.input_limit = 6;
        assert!(n.replace(0..0, "a😀e\u{301}"));
        assert_eq!(&*n.shown().text, "•••••");
        assert!(n.editor.history.is_none());
        assert!(!n.restore(false));
        n.editor.anchor = 1;
        n.editor.head = 5;
        n.editor.preedit = "한".into();
        n.editor.marked_cursor = Some(3);
        let shown = n.shown();
        assert_eq!(&*shown.text, "••••");
        assert_eq!((shown.head, shown.marked), (2, 1..2));
        n.data.input_flags = 0;
        assert_eq!(&*n.shown().text, "a한e\u{301}");
        n.editor.clear_preedit();
        assert_eq!(&*n.shown().text, "a😀e\u{301}");
        assert!(n.replace(0..1, "z"));
        assert!(n.editor.history.is_some());
        n.data.input_flags = SECURE;
        assert!(!n.restore(false));
        assert!(n.replace(1..1, "y"));
        assert!(n.editor.history.is_none());
        n.text.clear();
        n.placeholder = "hint".into();
        assert_eq!(&*n.shown().text, "hint");
    }
}
