use crate::{
    Layout,
    style::{color, number},
};
use serde_json::Value;
use tiny_skia::{
    FillRule, FilterQuality, Paint, PathBuilder, Pattern, Pixmap, Rect, SpreadMode, Transform,
};

fn rounded(path: &mut PathBuilder, b: Layout, radius: f32, inset: f32) {
    let (x, y) = (b.x + inset, b.y + inset);
    let (w, h) = (b.width - 2. * inset, b.height - 2. * inset);
    if w <= 0. || h <= 0. {
        return;
    }
    let (right, bottom) = (x + w, y + h);
    let r = (radius - inset).max(0.).min(w.min(h) * 0.5);
    let k = r * 0.5522848;
    path.move_to(x + r, y);
    path.line_to(right - r, y);
    path.cubic_to(right - r + k, y, right, y + r - k, right, y + r);
    path.line_to(right, bottom - r);
    path.cubic_to(
        right,
        bottom - r + k,
        right - r + k,
        bottom,
        right - r,
        bottom,
    );
    path.line_to(x + r, bottom);
    path.cubic_to(x + r - k, bottom, x, bottom - r + k, x, bottom - r);
    path.line_to(x, y + r);
    path.cubic_to(x, y + r - k, x + r - k, y, x + r, y);
    path.close();
}

pub fn background(canvas: &mut Pixmap, b: Layout, p: &Value, mask: Option<&tiny_skia::Mask>) {
    let radius = number(&p["borderRadius"])
        .unwrap_or_default()
        .min(b.width.min(b.height) * 0.5);
    let mut fill = |c: u32, inset: f32| {
        let [a, r, g, b8] = c.to_be_bytes();
        if a == 0 {
            return;
        }
        let mut paint = Paint::default();
        paint.set_color_rgba8(r, g, b8, a);
        let mut path = PathBuilder::new();
        rounded(&mut path, b, radius, 0.);
        if inset > 0. {
            rounded(&mut path, b, radius, inset);
        }
        if let Some(path) = path.finish() {
            canvas.fill_path(
                &path,
                &paint,
                FillRule::EvenOdd,
                Transform::identity(),
                mask,
            );
        }
    };
    if let Some(c) = color(&p["backgroundColor"]) {
        fill(c, 0.);
    }
    if let Some(w) = number(&p["borderWidth"]).filter(|w| *w > 0.) {
        fill(color(&p["borderColor"]).unwrap_or(0xff000000), w);
    }
}

pub fn image(
    canvas: &mut Pixmap,
    src: &Pixmap,
    b: Layout,
    mode: &Value,
    mask: Option<&tiny_skia::Mask>,
) {
    if b.width <= 0. || b.height <= 0. {
        return;
    }
    let (w, h) = (src.width() as f32, src.height() as f32);
    let (sx, sy) = (b.width / w, b.height / h);
    let (sx, sy) = match mode.as_str() {
        Some("stretch") => (sx, sy),
        Some("contain") => (sx.min(sy), sx.min(sy)),
        _ => (sx.max(sy), sx.max(sy)),
    };
    let x = b.x + (b.width - w * sx) * 0.5;
    let y = b.y + (b.height - h * sy) * 0.5;
    let Some(rect) = Rect::from_xywh(
        x.max(b.x),
        y.max(b.y),
        (w * sx).min(b.width),
        (h * sy).min(b.height),
    ) else {
        return;
    };
    let paint = Paint {
        shader: Pattern::new(
            src.as_ref(),
            SpreadMode::Pad,
            FilterQuality::Bilinear,
            1.,
            Transform::from_row(sx, 0., 0., sy, x, y),
        ),
        ..Default::default()
    };
    canvas.fill_rect(rect, &paint, Transform::identity(), mask);
}

pub fn fill_rect(canvas: &mut Pixmap, rect: Layout, argb: u32, clip: Layout) {
    let clipped = rect.intersect(clip);
    if clipped.width <= 0. || clipped.height <= 0. {
        return;
    }
    let [a, r, g, b] = argb.to_be_bytes();
    if a == 0 {
        return;
    }
    let Some(r_rect) = Rect::from_xywh(clipped.x, clipped.y, clipped.width, clipped.height) else {
        return;
    };
    let mut paint = Paint::default();
    paint.set_color_rgba8(r, g, b, a);
    canvas.fill_rect(r_rect, &paint, Transform::identity(), None);
}
