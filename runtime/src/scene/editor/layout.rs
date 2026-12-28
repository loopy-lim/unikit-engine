use super::super::paragraph;
use super::{MULTILINE, Node, SECURE};
use skia_safe::Rect;
use skia_safe::textlayout::{Paragraph, RectHeightStyle, RectWidthStyle};
use std::{borrow::Cow, ops::Range};
use unicode_segmentation::UnicodeSegmentation;

pub(super) struct Row {
    start: usize,
    end: usize,
    #[cfg(any(feature = "runtime", test))]
    trim: usize,
    top: f32,
    bottom: f32,
    #[cfg(feature = "runtime")]
    right: f32,
    hard: bool,
}

pub(super) struct Line {
    pub(super) paragraph: Paragraph,
    pub(super) rows: Vec<Row>,
    pub(super) origin: f32,
    pub(super) rise: f32,
    pub(super) caret: Rect,
    pub(super) marked: Range<usize>,
}

pub(super) struct Shown<'a> {
    pub(super) text: Cow<'a, str>,
    pub(super) head: usize,
    pub(super) marked: Range<usize>,
    pub(super) placeholder: bool,
}

pub(super) fn mask(text: &str) -> String {
    text.graphemes(true)
        .flat_map(|g| std::iter::repeat_n('\u{2022}', g.encode_utf16().count()))
        .collect()
}

fn edge(p: &Paragraph, start: usize, head: usize) -> f32 {
    p.get_rects_for_range(start..head, RectHeightStyle::Max, RectWidthStyle::Tight)
        .last()
        .map_or(0., |b| b.rect.right)
}

fn row_of(rows: &[Row], head: usize, wrapped: bool) -> Option<usize> {
    rows.iter()
        .position(|r| head < r.end + usize::from(r.hard) || wrapped && head == r.end)
        .or_else(|| rows.len().checked_sub(1))
}

#[cfg(any(feature = "runtime", test))]
impl Row {
    fn settle(&self, soft: bool, raw: usize) -> (usize, bool) {
        let mut position = raw.clamp(self.start, self.end);
        let mut wrapped = false;
        if soft && !self.hard && position >= self.trim {
            if self.trim < self.end {
                position = self.trim;
            } else {
                wrapped = true;
            }
        }
        (position, wrapped)
    }
}

#[cfg(feature = "runtime")]
impl Line {
    fn place(&self, index: usize, x: f32) -> (usize, bool) {
        let r = &self.rows[index];
        if r.start == r.end {
            return (r.start, false);
        }
        let raw = self
            .paragraph
            .get_glyph_position_at_coordinate((x, (r.top + r.bottom) * 0.5))
            .position
            .max(0) as usize;
        r.settle(index + 1 < self.rows.len(), raw)
    }

    pub(super) fn hit(&self, x: f32, y: f32) -> (usize, bool) {
        if self.rows.is_empty() {
            return (
                self.paragraph
                    .get_glyph_position_at_coordinate((x, y))
                    .position
                    .max(0) as usize,
                false,
            );
        }
        self.place(
            self.rows
                .iter()
                .position(|r| y < r.bottom)
                .unwrap_or(self.rows.len() - 1),
            x,
        )
    }

    pub(super) fn home(&self, head: usize, wrapped: bool) -> usize {
        row_of(&self.rows, head, wrapped).map_or(head, |i| self.rows[i].start)
    }

    pub(super) fn end(&self, head: usize, wrapped: bool) -> (usize, bool) {
        row_of(&self.rows, head, wrapped)
            .map_or((head, false), |i| self.place(i, self.rows[i].right + 1.))
    }

    pub(super) fn vertical(
        &self,
        head: usize,
        wrapped: bool,
        goal: Option<f32>,
        down: bool,
    ) -> (usize, bool, Option<f32>) {
        let Some(i) = row_of(&self.rows, head, wrapped) else {
            return (head, false, goal);
        };
        let x = goal.unwrap_or_else(|| edge(&self.paragraph, self.rows[i].start, head));
        let (position, sticky) = match i.checked_add_signed(if down { 1 } else { -1 }) {
            Some(target) if target < self.rows.len() => self.place(target, x),
            Some(_) => self.end(head, wrapped),
            None => (self.rows[i].start, false),
        };
        (position, sticky, Some(x))
    }
}

impl Node {
    pub(super) fn secure(&self) -> bool {
        self.data.input_flags & SECURE != 0
    }
    pub(super) fn multiline(&self) -> bool {
        self.data.input_flags & MULTILINE != 0 && !self.secure()
    }
    pub(super) fn shown(&self) -> Shown<'_> {
        let e = &self.editor;
        let (mut text, head, marked) = if !e.preedit.is_empty() {
            let start = e.range().start;
            let mut display = self.text.clone();
            display.replace_range(e.range(), &e.preedit);
            (
                Cow::Owned(display),
                start + e.marked_cursor.unwrap_or(e.preedit.len()),
                start..start + e.preedit.len(),
            )
        } else if self.text.is_empty() {
            (Cow::Borrowed(self.placeholder.as_str()), 0, 0..0)
        } else {
            (Cow::Borrowed(self.text.as_str()), e.head, e.range())
        };
        let units = |i: usize| text[..i].encode_utf16().count();
        let head = units(head);
        let marked = units(marked.start)..units(marked.end);
        let placeholder = self.text.is_empty() && e.preedit.is_empty();
        if self.secure() && !placeholder {
            text = Cow::Owned(mask(&text));
        }
        Shown {
            text,
            head,
            marked,
            placeholder,
        }
    }
    pub(super) fn line(&self) -> Line {
        let e = &self.editor;
        let mut style = self.data.style;
        let shown = self.shown();
        let text = &*shown.text;
        if shown.placeholder {
            style.foreground = self.data.placeholder_rgba;
        }
        style.bold_end = if self.data.input_bold == 1 {
            text.len() as u32
        } else {
            0
        };
        if !self.multiline() {
            let paragraph = paragraph(text, style, f32::INFINITY);
            let caret = edge(&paragraph, 0, shown.head);
            let shift = if self.focused {
                let right = (caret + 1. - style.content_width).max(0.);
                let limit = (paragraph.longest_line() + 1. - style.content_width).max(0.);
                e.shift.get().min(limit).min(caret).max(right)
            } else {
                0.
            };
            return Line {
                paragraph,
                rows: Vec::new(),
                origin: style.content_x - shift,
                rise: 0.,
                caret: Rect::new(caret, 0., caret, style.size),
                marked: shown.marked,
            };
        }
        let units = text.encode_utf16().count();
        let padded;
        let display = if text.is_empty() || text.ends_with('\n') {
            padded = format!("{text}\u{200b}");
            padded.as_str()
        } else {
            text
        };
        let paragraph = paragraph(display, style, style.content_width);
        let rows: Vec<Row> = paragraph
            .get_line_metrics()
            .into_iter()
            .map(|m| Row {
                start: m.start_index.min(units),
                end: m.end_index.min(units),
                #[cfg(any(feature = "runtime", test))]
                trim: m.end_excluding_whitespaces.min(units),
                top: (m.baseline - m.ascent) as f32,
                bottom: (m.baseline + m.descent) as f32,
                #[cfg(feature = "runtime")]
                right: (m.left + m.width) as f32,
                hard: m.hard_break,
            })
            .collect();
        let caret =
            row_of(&rows, shown.head, e.wrapped).map_or(Rect::new(0., 0., 0., style.size), |i| {
                let x = edge(&paragraph, rows[i].start, shown.head);
                Rect::new(x, rows[i].top, x, rows[i].bottom)
            });
        let view = self.data.content_height;
        let limit = (paragraph.height() - view).max(0.);
        let rise = if e.loose.get() {
            e.rise.get().clamp(0., limit)
        } else if self.focused {
            e.rise
                .get()
                .min(limit)
                .min(caret.top)
                .max((caret.bottom - view).max(0.))
        } else {
            0.
        };
        Line {
            paragraph,
            rows,
            origin: style.content_x,
            rise,
            caret,
            marked: shown.marked,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(start: usize, end: usize, trim: usize, hard: bool) -> Row {
        Row {
            start,
            end,
            trim,
            top: 0.,
            bottom: 10.,
            #[cfg(feature = "runtime")]
            right: 50.,
            hard,
        }
    }

    #[test]
    fn masks_every_utf16_unit_of_each_grapheme() {
        assert_eq!(mask("a😀e\u{301}한\n"), "•••••••");
        assert_eq!(mask(""), "");
    }

    #[test]
    fn skia_rows_use_utf16_and_preserve_empty_last_line() {
        let mut n = Node::default();
        n.data.input_flags = MULTILINE;
        n.data.style.content_width = 200.;
        n.data.style.size = 24.;
        n.text = "a😀b\nc\n".into();
        let line = n.line();
        let ranges: Vec<_> = line.rows.iter().map(|r| (r.start, r.end)).collect();
        assert_eq!(ranges, [(0, 4), (5, 6), (7, 7)]);
        assert_eq!(row_of(&line.rows, 7, false), Some(2));
    }

    #[test]
    fn caret_rows_follow_newlines_and_affinity() {
        let rows = [
            row(0, 3, 2, true),
            row(4, 6, 6, true),
            row(7, 7, 7, true),
            row(8, 9, 9, false),
        ];
        assert_eq!(row_of(&rows, 0, false), Some(0));
        assert_eq!(row_of(&rows, 2, false), Some(0));
        assert_eq!(row_of(&rows, 3, true), Some(0));
        assert_eq!(row_of(&rows, 4, false), Some(1));
        assert_eq!(row_of(&rows, 6, false), Some(1));
        assert_eq!(row_of(&rows, 7, false), Some(2));
        assert_eq!(row_of(&rows, 8, false), Some(3));
        assert_eq!(row_of(&rows, 9, false), Some(3));
        let wrapped = [row(0, 3, 2, false), row(3, 5, 5, false)];
        assert_eq!(row_of(&wrapped, 3, false), Some(1));
        assert_eq!(row_of(&wrapped, 3, true), Some(0));
        assert_eq!(row_of(&wrapped, 5, true), Some(1));
        assert_eq!(row_of(&[], 0, false), None);
    }

    #[test]
    fn wrapped_row_ends_keep_the_caret_on_the_row() {
        let soft = row(0, 3, 2, false);
        assert_eq!(soft.settle(true, 0), (0, false));
        assert_eq!(soft.settle(true, 2), (2, false));
        assert_eq!(soft.settle(true, 3), (2, false));
        assert_eq!(soft.settle(true, 7), (2, false));
        assert_eq!(soft.settle(false, 3), (3, false));
        assert_eq!(row(0, 2, 2, false).settle(true, 2), (2, true));
        assert_eq!(row(0, 2, 0, true).settle(true, 3), (2, false));
    }
}
