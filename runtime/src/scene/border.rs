use super::{Node, color};
use skia_safe::{Canvas, ClipOp, Paint, Path, PathEffect, Point, RRect, Rect, paint::Cap};

fn edge(canvas: &Canvas, outer: RRect, width: f32, rgba: u32, style: u8, aa: bool) {
    let mut paint = Paint::default();
    paint.set_color(color(rgba)).set_anti_alias(aa);
    if style == 0 {
        canvas.draw_rrect(outer, &paint);
        return;
    }
    let width = width.min(outer.width()).min(outer.height());
    if width <= 0. {
        return;
    }
    let (cap, pattern) = if style == 1 {
        (Cap::Round, [0., width * 2.])
    } else {
        (Cap::Butt, [width * 3., width * 3.])
    };
    let Some(dash) = PathEffect::dash(&pattern, 0.) else {
        return;
    };
    paint
        .set_anti_alias(true)
        .set_stroke(true)
        .set_stroke_cap(cap)
        .set_stroke_width(width)
        .set_path_effect(dash);
    let center = outer.with_inset((width * 0.5, width * 0.5));
    if center.is_empty() {
        let bounds = outer.rect();
        if bounds.width() >= bounds.height() {
            canvas.draw_line(
                (bounds.left, bounds.center_y()),
                (bounds.right, bounds.center_y()),
                &paint,
            );
        } else {
            canvas.draw_line(
                (bounds.center_x(), bounds.top),
                (bounds.center_x(), bounds.bottom),
                &paint,
            );
        }
    } else {
        canvas.draw_path(&Path::rrect(center, None), &paint);
    }
}

impl Node {
    pub(super) fn draw_border(&self, canvas: &Canvas, outer: RRect, aa: bool, clip: bool) {
        let widths = self.data.border_widths;
        let colors = self.data.border_colors;
        let [top, right, bottom, left] = widths;
        let (w, h) = (self.data.layout.w, self.data.layout.h);
        let span = |size: f32, start: f32, end: f32| {
            if start + end > size {
                let split = (size as f64 * start as f64 / (start as f64 + end as f64)) as f32;
                (split, split)
            } else {
                (start, size - end)
            }
        };
        let (x0, x1) = span(w, left, right);
        let (y0, y1) = span(h, top, bottom);
        let inner_bounds = Rect::new(x0, y0, x1, y1);
        let styles = self.data.border_styles;
        canvas.save();
        let inner_clip = if !inner_bounds.is_empty() {
            let radii = std::array::from_fn(|i| {
                let r = outer.radii_ref()[i];
                let dx = if i == 0 || i == 3 { left } else { right };
                let dy = if i < 2 { top } else { bottom };
                Point::new((r.x - dx).max(0.), (r.y - dy).max(0.))
            });
            let inner = RRect::new_rect_radii(inner_bounds, &radii);
            canvas.clip_rrect(inner, ClipOp::Difference, aa);
            inner
        } else {
            RRect::default()
        };
        let uniform = colors == [colors[0]; 4]
            && styles == [styles[0]; 4]
            && (styles[0] == 0 || widths == [top; 4]);
        if !uniform || styles[0] != 0 {
            canvas.clip_rrect(outer, None, aa);
        }
        if uniform {
            edge(canvas, outer, top, colors[0], styles[0], aa);
        } else {
            let corners = Rect::from_wh(w, h).to_quad(None);
            let center = inner_bounds.center();
            let inner = inner_bounds.to_quad(None);
            for i in 0..4 {
                if widths[i] == 0. {
                    continue;
                }
                let j = (i + 1) % 4;
                let points = [corners[i], corners[j], inner[j], center, inner[i]];
                let region = Path::polygon(&points, true, None, true);
                if styles[i] == 0 {
                    canvas.draw_path(&region, Paint::default().set_color(color(colors[i])));
                } else {
                    canvas.save();
                    canvas.clip_path(&region, None, false);
                    edge(canvas, outer, widths[i], colors[i], styles[i], aa);
                    canvas.restore();
                }
            }
        }
        canvas.restore();
        if clip {
            canvas.clip_rrect(inner_clip, None, aa);
        }
    }
}
