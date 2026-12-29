use crate::{
    Hit, Layout, Node,
    input::floor_char_boundary,
    style::{color, number},
};
use cosmic_text::{
    Align, Attrs, Buffer, Color, Cursor, Family, FontSystem, Metrics, Shaping, Style, SwashCache,
    Weight, Wrap,
};
use serde_json::Value;
use std::cell::RefCell;
use std::ops::Range;
use taffy::Size;
use tiny_skia::Pixmap;

fn system_fonts() -> FontSystem {
    let fonts = FontSystem::new();
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let (locale, mut db) = fonts.into_locale_and_db();
        #[cfg(target_os = "android")]
        {
            db.load_fonts_dir("/system/fonts");
            db.set_sans_serif_family("Roboto");
        }
        #[cfg(target_os = "ios")]
        {
            let root = std::env::var_os("SIMULATOR_ROOT").unwrap_or_else(|| "/".into());
            db.load_fonts_dir(std::path::Path::new(&root).join("System/Library/Fonts"));
            db.set_sans_serif_family("Helvetica Neue");
        }
        return FontSystem::new_with_locale_and_db(locale, db);
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    fonts
}

thread_local! {
    static FONTS: RefCell<FontSystem> = RefCell::new(system_fonts());
}

#[derive(Clone)]
pub struct Paragraph {
    buffer: Buffer,
    targets: Vec<i32>,
    text: String,
    line_height: f32,
    singleline: bool,
    min_lines: usize,
    align: Option<Align>,
}

fn apply_text_props<'a>(
    p: &'a Value,
    mut attrs: Attrs<'a>,
    mut metrics: Metrics,
) -> (Attrs<'a>, Metrics) {
    if let Some(size) = number(&p["fontSize"]) {
        metrics.font_size = size.clamp(1., 256.);
        metrics.line_height = metrics.font_size * 1.25;
    }
    if let Some(h) = number(&p["lineHeight"]) {
        metrics.line_height = h.clamp(1., 1024.);
    }
    attrs = attrs.metrics(metrics);
    if let Some(c) = color(&p["color"]) {
        attrs = attrs.color(Color(c));
    }
    if let Some(f) = p["fontFamily"].as_str() {
        attrs = attrs.family(Family::Name(f));
    }
    if let Some(w) = p["fontWeight"].as_str() {
        attrs = attrs.weight(match w {
            "bold" => Weight::BOLD,
            _ => Weight(w.parse().unwrap_or(400)),
        });
    }
    if let Some(s) = p["fontStyle"].as_str() {
        attrs = attrs.style(if s == "italic" {
            Style::Italic
        } else {
            Style::Normal
        });
    }
    (attrs, metrics)
}

fn alignment(p: &Value) -> Option<Align> {
    match p["textAlign"].as_str() {
        Some("left") => Some(Align::Left),
        Some("right") => Some(Align::Right),
        Some("center") => Some(Align::Center),
        Some("justify") => Some(Align::Justified),
        _ => None,
    }
}

fn spans<'a>(
    node: &Node<'a>,
    attrs: Attrs<'a>,
    metrics: Metrics,
    runs: &mut Vec<(&'a str, Attrs<'a>)>,
    targets: &mut Vec<i32>,
) {
    let p = node.props;
    let (mut attrs, metrics) = apply_text_props(p, attrs, metrics);
    if p["onClick"] == true {
        attrs = attrs.metadata(targets.len());
        targets.push(node.tag);
    }
    if node.name == "RCTRawText" {
        runs.push((p["text"].as_str().unwrap_or_default(), attrs));
    } else {
        for child in &node.children {
            spans(child, attrs.clone(), metrics, runs, targets);
        }
    }
}

impl Paragraph {
    pub fn new(node: &Node) -> Result<Self, String> {
        if FONTS.with_borrow(|f| f.db().is_empty()) {
            return Err("No system fonts available".into());
        }
        let metrics = Metrics::new(14., 17.5);
        let mut buffer = Buffer::new_empty(metrics);
        let mut runs = Vec::new();
        let mut targets = Vec::new();
        spans(
            node,
            Attrs::new().metadata(usize::MAX),
            metrics,
            &mut runs,
            &mut targets,
        );
        let align = alignment(node.props);
        buffer.set_wrap(Wrap::WordOrGlyph);
        buffer.set_rich_text(runs, &Attrs::new(), Shaping::Advanced, align);
        Ok(Self {
            buffer,
            targets,
            text: String::new(),
            line_height: metrics.line_height,
            singleline: false,
            min_lines: 0,
            align,
        })
    }

    pub fn new_input(
        props: &Value,
        display_text: &str,
        color_override: Option<u32>,
        multiline: bool,
        min_lines: usize,
    ) -> Result<Self, String> {
        if FONTS.with_borrow(|f| f.db().is_empty()) {
            return Err("No system fonts available".into());
        }
        let base_metrics = Metrics::new(14., 17.5);
        let (mut attrs, metrics) = apply_text_props(props, Attrs::new(), base_metrics);
        if let Some(c) = color_override {
            attrs = attrs.color(Color(c));
        }
        let align = alignment(props);
        let mut buffer = Buffer::new_empty(metrics);
        buffer.set_wrap(if multiline {
            Wrap::WordOrGlyph
        } else {
            Wrap::None
        });
        buffer.set_rich_text(
            [(display_text, attrs)],
            &Attrs::new(),
            Shaping::Advanced,
            align,
        );
        Ok(Self {
            buffer,
            targets: Vec::new(),
            text: display_text.to_owned(),
            line_height: metrics.line_height,
            singleline: !multiline,
            min_lines: min_lines.max(1),
            align,
        })
    }

    fn shape(&mut self, width: f32, fonts: &mut FontSystem) {
        self.buffer
            .set_size(width.is_finite().then_some(width.max(1.)), None);
        self.buffer.shape_until_scroll(fonts, false);
    }

    pub fn measure(&mut self, width: f32) -> Size<f32> {
        FONTS.with_borrow_mut(|fonts| self.shape(width, fonts));
        let mut size = Size::<f32>::ZERO;
        let mut last_line_i = None;
        for line in self.buffer.layout_runs() {
            size.width = size.width.max(line.line_w.ceil());
            size.height = (line.line_top + line.line_height).ceil();
            last_line_i = Some(line.line_i);
        }
        if self.min_lines > 0 {
            let expected_lines = self.text.bytes().filter(|&b| b == b'\n').count();
            if self.text.ends_with('\n') && last_line_i.is_none_or(|i| i < expected_lines) {
                size.height = (size.height + self.line_height).ceil();
            }
            let min_h = (self.min_lines as f32 * self.line_height).ceil();
            size.height = if self.singleline {
                self.line_height.ceil()
            } else {
                size.height.max(min_h)
            };
            size.width = size.width.max(2.);
        }
        size
    }

    pub fn prepared_for(&self, width: f32) -> bool {
        self.buffer.size().0 == Some(width.max(1.))
    }

    pub fn prepare(&mut self, width: f32) {
        FONTS.with_borrow_mut(|fonts| self.shape(width, fonts));
    }

    pub fn line_height(&self) -> f32 {
        self.line_height
    }

    pub fn content_size(&self) -> [f32; 2] {
        let mut w = 0.0_f32;
        let mut h = 0.0_f32;
        let mut last_line_i = None;
        for line in self.buffer.layout_runs() {
            w = w.max(line.line_w);
            h = h.max(line.line_top + line.line_height);
            last_line_i = Some(line.line_i);
        }
        if self.min_lines > 0 {
            let expected_lines = self.text.bytes().filter(|&b| b == b'\n').count();
            if self.text.ends_with('\n') && last_line_i.is_none_or(|i| i < expected_lines) {
                h += self.line_height;
            }
            h = h.max(self.min_lines as f32 * self.line_height);
        }
        [w, h]
    }

    fn aligned_origin(&self, content_width: f32) -> f32 {
        match self.align {
            Some(Align::Center) => (content_width * 0.5).max(0.0),
            Some(Align::Right) => content_width.max(0.0),
            _ => 0.0,
        }
    }

    pub fn caret_rect(&self, byte_offset: usize, content_width: f32) -> (f32, f32, f32) {
        if self.text.is_empty() {
            return (self.aligned_origin(content_width), 0.0, self.line_height);
        }
        let cursor = byte_to_cursor(&self.text, byte_offset);
        let mut matched: Option<(f32, f32, f32)> = None;
        let mut last_for_line: Option<(f32, f32, f32)> = None;
        let mut last_any: Option<(usize, f32, f32, f32)> = None;
        for run in self.buffer.layout_runs() {
            let run_end_x = run
                .glyphs
                .last()
                .map_or_else(|| self.aligned_origin(content_width), |g| g.x + g.w);
            last_any = Some((run.line_i, run_end_x, run.line_top, run.line_height));
            if run.line_i != cursor.line {
                continue;
            }
            if run.glyphs.is_empty() {
                return (
                    self.aligned_origin(content_width),
                    run.line_top,
                    run.line_height,
                );
            }
            last_for_line = Some((run_end_x, run.line_top, run.line_height));
            for glyph in run.glyphs {
                if cursor.index <= glyph.start {
                    let x = if glyph.level.is_rtl() {
                        glyph.x + glyph.w
                    } else {
                        glyph.x
                    };
                    return (x, run.line_top, run.line_height);
                }
                if cursor.index < glyph.end {
                    let span = (glyph.end - glyph.start).max(1) as f32;
                    let frac = (cursor.index - glyph.start) as f32 / span;
                    let x = if glyph.level.is_rtl() {
                        glyph.x + glyph.w * (1.0 - frac)
                    } else {
                        glyph.x + glyph.w * frac
                    };
                    return (x, run.line_top, run.line_height);
                }
                if cursor.index == glyph.end {
                    let x = if glyph.level.is_rtl() {
                        glyph.x
                    } else {
                        glyph.x + glyph.w
                    };
                    matched = Some((x, run.line_top, run.line_height));
                }
            }
        }
        if let Some(rect) = matched.or(last_for_line) {
            return rect;
        }
        if let Some((last_i, end_x, top, height)) = last_any {
            if cursor.line > last_i {
                let extra = (cursor.line - last_i - 1) as f32 * self.line_height;
                return (
                    self.aligned_origin(content_width),
                    top + height + extra,
                    self.line_height,
                );
            }
            return (end_x, top, height);
        }
        (self.aligned_origin(content_width), 0.0, self.line_height)
    }

    pub fn highlight_rects(&self, range: Range<usize>) -> Vec<(f32, f32, f32, f32)> {
        if range.start >= range.end || self.text.is_empty() {
            return Vec::new();
        }
        let start = byte_to_cursor(&self.text, range.start);
        let end = byte_to_cursor(&self.text, range.end);
        let mut rects = Vec::new();
        for run in self.buffer.layout_runs() {
            let mut had = false;
            for (x, w) in run.highlight(start, end) {
                if w > 0.0 {
                    rects.push((x, run.line_top, w, run.line_height));
                    had = true;
                }
            }
            if !had && run.glyphs.is_empty() && run.line_i >= start.line && run.line_i < end.line {
                rects.push((0.0, run.line_top, 4.0, run.line_height));
            }
        }
        rects
    }

    pub fn hit_byte(&self, x: f32, y: f32) -> usize {
        if self.text.is_empty() {
            return 0;
        }
        if let Some(cursor) = self.buffer.hit(x, y) {
            return cursor_to_byte(&self.text, cursor);
        }
        if y < 0.0 {
            return 0;
        }
        if let Some(last) = self.buffer.layout_runs().last()
            && let Some(cursor) = self.buffer.hit(x, last.line_top + last.line_height * 0.5)
        {
            return cursor_to_byte(&self.text, cursor);
        }
        self.text.len()
    }

    pub fn vertical_move(
        &self,
        current_byte: usize,
        down: bool,
        goal_x: Option<f32>,
        content_width: f32,
    ) -> (usize, Option<f32>) {
        if self.text.is_empty() {
            return (0, goal_x);
        }
        let (cx, cy, _) = self.caret_rect(current_byte, content_width);
        let target_x = goal_x.unwrap_or(cx);
        let mut runs: Vec<(f32, f32, usize)> = self
            .buffer
            .layout_runs()
            .map(|r| (r.line_top, r.line_height, r.line_i))
            .collect();
        let expected_lines = self.text.bytes().filter(|&b| b == b'\n').count();
        if self.text.ends_with('\n')
            && let Some(&(top, height, last_i)) = runs.last()
            && last_i < expected_lines
        {
            runs.push((top + height, self.line_height, expected_lines));
        }
        if runs.is_empty() {
            return (if down { self.text.len() } else { 0 }, Some(target_x));
        }
        let current_idx = runs
            .iter()
            .position(|(top, _, _)| (*top - cy).abs() < 1.0)
            .unwrap_or(0);
        if down {
            if current_idx + 1 >= runs.len() {
                (self.text.len(), Some(target_x))
            } else {
                let (top, height, line_i) = runs[current_idx + 1];
                if self.text.ends_with('\n') && line_i == expected_lines {
                    (self.text.len(), Some(target_x))
                } else {
                    (self.hit_byte(target_x, top + height * 0.5), Some(target_x))
                }
            }
        } else if current_idx == 0 {
            (0, Some(target_x))
        } else {
            let (top, height, _) = runs[current_idx - 1];
            (self.hit_byte(target_x, top + height * 0.5), Some(target_x))
        }
    }

    pub fn visual_line_edge(&self, current_byte: usize, to_end: bool, content_width: f32) -> usize {
        if self.text.is_empty() {
            return 0;
        }
        let (_, cy, _) = self.caret_rect(current_byte, content_width);
        let line_starts = line_start_offsets(&self.text);
        for run in self.buffer.layout_runs() {
            if (run.line_top - cy).abs() < 1.0 {
                let base = line_starts
                    .get(run.line_i)
                    .copied()
                    .unwrap_or(self.text.len());
                if run.glyphs.is_empty() {
                    return base;
                }
                let local = if to_end {
                    run.glyphs.iter().map(|g| g.end).max().unwrap_or(0)
                } else {
                    run.glyphs.iter().map(|g| g.start).min().unwrap_or(0)
                };
                return floor_char_boundary(&self.text, (base + local).min(self.text.len()));
            }
        }
        if to_end { self.text.len() } else { 0 }
    }

    pub fn hits(&self, content: Layout, clip: Layout, scroll: Option<i32>, hits: &mut Vec<Hit>) {
        if self.targets.is_empty() {
            return;
        }
        for line in self.buffer.layout_runs() {
            for glyph in line.glyphs {
                if let Some(&tag) = self.targets.get(glyph.metadata)
                    && tag != content.tag
                {
                    let rect = Layout {
                        tag,
                        x: content.x + glyph.x,
                        y: content.y + line.line_top,
                        width: glyph.w,
                        height: line.line_height,
                    };
                    hits.push(Hit {
                        rect: rect.intersect(clip),
                        target: Some(tag),
                        scroll,
                        input: None,
                    });
                }
            }
        }
    }

    pub fn paint(
        &self,
        canvas: &mut Pixmap,
        content: Layout,
        clip: Layout,
        cache: &mut SwashCache,
    ) {
        self.paint_offset(canvas, [content.x, content.y], clip, cache);
    }

    pub fn paint_offset(
        &self,
        canvas: &mut Pixmap,
        origin: [f32; 2],
        clip: Layout,
        cache: &mut SwashCache,
    ) {
        let stride = canvas.width() as usize;
        FONTS.with_borrow_mut(|fonts| {
            for line in self.buffer.layout_runs() {
                let y = origin[1] + line.line_top;
                if y >= clip.y + clip.height + 256. {
                    break;
                }
                if y + line.line_height + 256. <= clip.y {
                    continue;
                }
                for glyph in line.glyphs {
                    let x = origin[0] + glyph.x;
                    if x >= clip.x + clip.width + 256. || x + glyph.w + 256. <= clip.x {
                        continue;
                    }
                    let base = glyph.color_opt.unwrap_or(Color(0xff000000));
                    let g = glyph.physical((origin[0], origin[1] + line.line_y), 1.);
                    cache.with_pixels(fonts, g.cache_key, base, |dx, dy, c| {
                        let (x, y) = (g.x + dx, g.y + dy);
                        if !clip.contains(x as f32 + 0.5, y as f32 + 0.5) {
                            return;
                        }
                        let i = 4 * (y as usize * stride + x as usize);
                        let a = u32::from(c.a()) * u32::from(base.a()) / 255;
                        for (dst, src) in canvas.data_mut()[i..i + 3].iter_mut().zip(c.as_rgba()) {
                            *dst = ((u32::from(src) * a + u32::from(*dst) * (255 - a) + 127) / 255)
                                as u8;
                        }
                    });
                }
            }
        });
    }
}

fn line_start_offsets(text: &str) -> Vec<usize> {
    let mut starts = vec![0];
    for (idx, b) in text.bytes().enumerate() {
        if b == b'\n' {
            starts.push(idx + 1);
        }
    }
    starts
}

fn byte_to_cursor(text: &str, byte_offset: usize) -> Cursor {
    let clamped = floor_char_boundary(text, byte_offset);
    let before = &text[..clamped];
    let line = before.bytes().filter(|&b| b == b'\n').count();
    let line_start = before.rfind('\n').map_or(0, |i| i + 1);
    Cursor::new(line, clamped - line_start)
}

fn cursor_to_byte(text: &str, cursor: Cursor) -> usize {
    let starts = line_start_offsets(text);
    let Some(&start) = starts.get(cursor.line) else {
        return text.len();
    };
    let end = starts
        .get(cursor.line + 1)
        .map_or(text.len(), |&next| next.saturating_sub(1));
    let line_len = end.saturating_sub(start);
    floor_char_boundary(text, start + cursor.index.min(line_len))
}
