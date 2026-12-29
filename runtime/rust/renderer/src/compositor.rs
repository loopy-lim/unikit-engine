use crate::{
    Frame, Hit, InputMetrics, Layout, Scene, ScrollState,
    input::{InputState, VerticalAlign},
    paint, style,
};
use cosmic_text::SwashCache;
use tiny_skia::{Mask, Pixmap};

#[derive(Clone, Copy, PartialEq)]
struct Placement {
    bounds: Layout,
    content: Layout,
    clip: Layout,
    generation: u64,
    paragraph: bool,
    input_scroll: [f32; 2],
}

impl Placement {
    fn coverage(self) -> Layout {
        if self.paragraph {
            self.clip
        } else {
            self.bounds.intersect(self.clip)
        }
    }
}

#[derive(Clone, Copy)]
struct Context {
    origin: [f32; 2],
    clip: Layout,
    target: Option<i32>,
    scroll: Option<i32>,
    interactive: bool,
}

struct Preroll<'a> {
    scene: &'a Scene,
    scroll: &'a ScrollState,
    input: &'a mut InputState,
    frame: &'a mut Frame,
    commands: Vec<Placement>,
}

impl Preroll<'_> {
    fn visit(&mut self, tag: i32, mut ctx: Context) -> Result<(), String> {
        let layer = &self.scene.layers[&tag];
        let p = &layer.props;
        if p["display"] == "none" {
            return Ok(());
        }
        let l = &layer.layout;
        let mut offset = [0.0_f32; 2];
        if let Some(transforms) = p["transform"].as_array() {
            for transform in transforms {
                for (axis, key) in ["translateX", "translateY"].iter().enumerate() {
                    if let Some(value) = transform[*key].as_f64() {
                        offset[axis] += value as f32;
                    }
                }
            }
            if offset
                .iter()
                .any(|v| !v.is_finite() || v.abs() > 1_000_000.)
            {
                offset = [0., 0.];
            }
        }
        let bounds = Layout {
            tag,
            x: ctx.origin[0] + l.location.x + offset[0],
            y: ctx.origin[1] + l.location.y + offset[1],
            width: l.size.width,
            height: l.size.height,
        };
        self.frame.boxes.push(bounds);
        let content = Layout {
            x: bounds.x + l.padding.left + l.border.left,
            y: bounds.y + l.padding.top + l.border.top,
            width: l.content_box_width(),
            height: l.content_box_height(),
            ..bounds
        };
        if layer.scroll {
            ctx.scroll = Some(tag);
        }
        if layer.input {
            ctx.target = (p["onClick"] == true).then_some(tag);
        } else if p["onClick"] == true {
            ctx.target = Some(tag);
        }
        ctx.interactive &= p["pointerEvents"] != "none";
        if ctx.interactive && p["pointerEvents"] != "box-none" {
            let hit_input = (layer.input && self.input.get(tag).is_some_and(|e| e.config.editable))
                .then_some(tag);
            self.frame.hits.push(Hit {
                rect: bounds.intersect(ctx.clip),
                target: ctx.target,
                scroll: ctx.scroll,
                input: hit_input,
            });
        }
        ctx.interactive &= p["pointerEvents"] != "box-only";
        if layer.scroll || p["overflow"] == "hidden" || p["overflow"] == "scroll" {
            ctx.clip = ctx.clip.intersect(bounds);
        }

        let mut input_scroll = [0.0, 0.0];
        if layer.input
            && let Some(text) = &layer.text
        {
            let focused = self.input.focused() == Some(tag);
            if let Some(entry) = self.input.get_mut(tag) {
                let display = entry.display_model(focused);
                let [text_w, text_h] = text.content_size();
                let line_h = text.line_height();
                let vertical_offset = if entry.config.multiline {
                    match entry.config.text_align_vertical {
                        VerticalAlign::Top => 0.0,
                        VerticalAlign::Bottom => (content.height - text_h).max(0.0),
                        VerticalAlign::Center => ((content.height - text_h) * 0.5).max(0.0).floor(),
                    }
                } else {
                    match entry.config.text_align_vertical {
                        VerticalAlign::Top => 0.0,
                        VerticalAlign::Bottom => (content.height - line_h).max(0.0),
                        VerticalAlign::Center => ((content.height - line_h) * 0.5).max(0.0).floor(),
                    }
                };
                let (cx, cy, ch) = text.caret_rect(display.caret_byte, content.width);
                if entry.config.multiline {
                    let max_y = (text_h - content.height).max(0.0);
                    if focused && entry.keep_caret_visible {
                        if cy < entry.scroll[1] {
                            entry.scroll[1] = cy.max(0.0);
                        } else if cy + ch > entry.scroll[1] + content.height {
                            entry.scroll[1] = (cy + ch - content.height).max(0.0);
                        }
                        entry.keep_caret_visible = false;
                    }
                    entry.scroll[0] = 0.0;
                    entry.scroll[1] = entry.scroll[1].clamp(0.0, max_y);
                } else {
                    let max_x = (text_w + 2.0 - content.width).max(0.0);
                    if focused && entry.keep_caret_visible {
                        if cx < entry.scroll[0] {
                            entry.scroll[0] = cx.max(0.0);
                        } else if cx + 2.0 > entry.scroll[0] + content.width {
                            entry.scroll[0] = (cx + 2.0 - content.width).max(0.0);
                        }
                        entry.keep_caret_visible = false;
                    }
                    entry.scroll[0] = entry.scroll[0].clamp(0.0, max_x);
                    entry.scroll[1] = 0.0;
                }
                input_scroll = entry.scroll;
                let caret = Layout {
                    tag,
                    x: content.x + cx - entry.scroll[0],
                    y: content.y + vertical_offset + cy - entry.scroll[1],
                    width: 1.5,
                    height: ch,
                };
                self.frame.inputs.insert(
                    tag,
                    InputMetrics {
                        tag,
                        content,
                        clip: content.intersect(ctx.clip),
                        scroll: entry.scroll,
                        vertical_offset,
                        caret,
                    },
                );
            }
        }

        self.commands.push(Placement {
            bounds,
            content,
            clip: ctx.clip,
            generation: layer.generation,
            paragraph: layer.text.is_some() && !layer.input,
            input_scroll,
        });
        if ctx.interactive
            && !layer.input
            && let Some(text) = &layer.text
        {
            text.hits(content, ctx.clip, ctx.scroll, &mut self.frame.hits);
        }
        let offset = self.scroll.offset(tag);
        ctx.origin = [bounds.x - offset[0], bounds.y - offset[1]];
        for &child in &layer.children {
            self.visit(child, ctx)?;
        }
        Ok(())
    }
}

fn damage(previous: &[Placement], current: &[Placement]) -> Option<Layout> {
    let mut dirty: Option<Layout> = None;
    for i in 0..previous.len().max(current.len()) {
        let (before, after) = (previous.get(i), current.get(i));
        if before == after {
            continue;
        }
        for item in [before, after].into_iter().flatten() {
            let b = item.coverage();
            if b.width <= 0. || b.height <= 0. {
                continue;
            }
            let x = b.x.floor();
            let y = b.y.floor();
            let right = (b.x + b.width).ceil();
            let bottom = (b.y + b.height).ceil();
            let rect = dirty.get_or_insert(Layout {
                x,
                y,
                ..Default::default()
            });
            let right = right.max(rect.x + rect.width);
            let bottom = bottom.max(rect.y + rect.height);
            rect.x = x.min(rect.x);
            rect.y = y.min(rect.y);
            rect.width = right - rect.x;
            rect.height = bottom - rect.y;
        }
    }
    dirty
}

#[derive(Default)]
pub(super) struct Compositor {
    previous: Vec<Placement>,
    canvas: Option<Pixmap>,
}

impl Compositor {
    pub fn compose(
        &mut self,
        scene: &Scene,
        scroll: &ScrollState,
        input: &mut InputState,
        frame: &mut Frame,
    ) -> Result<(), String> {
        let [width, height] = scene.size;
        let screen = Layout {
            width: width as f32,
            height: height as f32,
            ..Default::default()
        };
        frame.boxes.clear();
        frame.hits.clear();
        frame.inputs.clear();
        frame.scrolls.clear();
        frame.scrolls.extend(
            scene
                .views
                .iter()
                .map(|v| (v.tag, scroll.offset(v.tag), v.content)),
        );
        let mut preroll = Preroll {
            scene,
            scroll,
            input,
            frame,
            commands: Vec::with_capacity(scene.layers.len()),
        };
        let ctx = Context {
            origin: [0., 0.],
            clip: screen,
            target: None,
            scroll: None,
            interactive: true,
        };
        for &tag in &scene.roots {
            preroll.visit(tag, ctx)?;
        }
        let commands = preroll.commands;
        frame.damage = if [frame.width, frame.height] != scene.size {
            self.canvas =
                Some(Pixmap::new(width, height).ok_or("Cannot allocate renderer surface")?);
            frame.width = width;
            frame.height = height;
            frame.pixels.resize((width * height) as usize, 0xffffff);
            Some(screen)
        } else {
            damage(&self.previous, &commands).map(|r| r.intersect(screen))
        };
        if let Some(region) = frame.damage {
            raster(
                scene,
                input,
                &commands,
                region,
                frame,
                self.canvas.as_mut().ok_or("Missing canvas")?,
            )?;
        }
        self.previous = commands;
        Ok(())
    }
}

fn raster(
    scene: &Scene,
    input: &InputState,
    commands: &[Placement],
    region: Layout,
    frame: &mut Frame,
    canvas: &mut Pixmap,
) -> Result<(), String> {
    let (w, h) = (frame.width, frame.height);
    let rows = (region.y as usize..(region.y + region.height) as usize).map(|y| {
        let start = y * w as usize + region.x as usize;
        start..start + region.width as usize
    });
    for row in rows.clone() {
        canvas.data_mut()[row.start * 4..row.end * 4].fill(255);
    }
    let mut glyphs = SwashCache::new();
    let mut mask = None;
    let mut last_clip = None;
    for &item in commands {
        let visible = item.coverage().intersect(region);
        if visible.width <= 0. || visible.height <= 0. {
            continue;
        }
        let tag = item.bounds.tag;
        let layer = &scene.layers[&tag];
        let clip = item.clip;
        let clipped = clip.width < w as f32 || clip.height < h as f32;
        if clipped && last_clip != Some(clip) {
            if mask.is_none() {
                mask = Mask::new(w, h);
            }
            let m = mask.as_mut().ok_or("Cannot allocate clip mask")?;
            m.clear();
            let left = clip.x.round() as usize;
            let right = ((clip.x + clip.width).round() as usize).min(w as usize);
            let top = clip.y.round() as usize;
            let bottom = ((clip.y + clip.height).round() as usize).min(h as usize);
            for row in m
                .data_mut()
                .chunks_exact_mut(w as usize)
                .take(bottom)
                .skip(top)
            {
                row[left..right].fill(255);
            }
            last_clip = Some(clip);
        }
        let mask = if clipped { mask.as_ref() } else { None };
        paint::background(canvas, item.bounds, &layer.props, mask);
        if let Some(image) = &layer.image {
            paint::image(
                canvas,
                image,
                item.content,
                &layer.props["resizeMode"],
                mask,
            );
        }
        if layer.input {
            let input_clip = item.content.intersect(clip).intersect(region);
            if input_clip.width > 0.
                && input_clip.height > 0.
                && let (Some(text), Some(entry), Some(metrics)) =
                    (&layer.text, input.get(tag), frame.inputs.get(&tag))
            {
                let focused = input.focused() == Some(tag);
                let display = entry.display_model(focused);
                let origin = [
                    item.content.x - metrics.scroll[0],
                    item.content.y + metrics.vertical_offset - metrics.scroll[1],
                ];
                if let Some(sel) = display.selection_range {
                    let sel_color = entry
                        .config
                        .selection_color
                        .map(|c| {
                            if (c >> 24) == 0xff {
                                (0x66 << 24) | (c & 0x00ff_ffff)
                            } else {
                                c
                            }
                        })
                        .unwrap_or(0x6641_91ff);
                    for (rx, ry, rw, rh) in text.highlight_rects(sel) {
                        paint::fill_rect(
                            canvas,
                            Layout {
                                tag,
                                x: origin[0] + rx,
                                y: origin[1] + ry,
                                width: rw,
                                height: rh,
                            },
                            sel_color,
                            input_clip,
                        );
                    }
                }
                text.paint_offset(canvas, origin, input_clip, &mut glyphs);
                if let Some(pre) = display.preedit_range {
                    let fg = style::color(&layer.props["color"]).unwrap_or(0xff00_0000);
                    for (rx, ry, rw, rh) in text.highlight_rects(pre) {
                        paint::fill_rect(
                            canvas,
                            Layout {
                                tag,
                                x: origin[0] + rx,
                                y: origin[1] + ry + (rh - 1.5).max(0.0),
                                width: rw,
                                height: 1.5,
                            },
                            fg,
                            input_clip,
                        );
                    }
                }
                if display.show_caret {
                    let caret_color = entry
                        .config
                        .cursor_color
                        .or(entry.config.selection_color)
                        .or_else(|| style::color(&layer.props["color"]))
                        .unwrap_or(0xff00_0000);
                    let (cx, cy, ch) = text.caret_rect(display.caret_byte, item.content.width);
                    let caret_x = (origin[0] + cx).clamp(
                        item.content.x,
                        (item.content.x + item.content.width - 1.5).max(item.content.x),
                    );
                    paint::fill_rect(
                        canvas,
                        Layout {
                            tag,
                            x: caret_x,
                            y: origin[1] + cy,
                            width: 1.5,
                            height: ch,
                        },
                        caret_color,
                        input_clip,
                    );
                }
            }
        } else if let Some(text) = &layer.text {
            text.paint(canvas, item.content, clip.intersect(region), &mut glyphs);
        }
    }
    for row in rows {
        for (dst, p) in frame.pixels[row.clone()]
            .iter_mut()
            .zip(&canvas.pixels()[row])
        {
            *dst = u32::from_be_bytes([0, p.red(), p.green(), p.blue()]);
        }
    }
    Ok(())
}
