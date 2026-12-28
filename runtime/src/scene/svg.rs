use super::Scene;
use skia_safe::{Canvas, Color, Matrix, Paint, Path, PathEffect, PathFillType, RRect, Rect, paint};

const MAGIC: u8 = 0x53;
const VERSION: u8 = 1;
const MAX_PATH_BYTES: usize = 262_144;
const MAX_DASH_COUNT: usize = 128;
const MAX_SVG_DEPTH: usize = 256;

const PROP_FILL: u16 = 1 << 0;
const PROP_FILL_OPACITY: u16 = 1 << 1;
const PROP_FILL_RULE: u16 = 1 << 2;
const PROP_STROKE: u16 = 1 << 3;
const PROP_STROKE_OPACITY: u16 = 1 << 4;
const PROP_STROKE_WIDTH: u16 = 1 << 5;
const PROP_STROKE_LINECAP: u16 = 1 << 6;
const PROP_STROKE_LINEJOIN: u16 = 1 << 7;
const PROP_STROKE_MITERLIMIT: u16 = 1 << 8;
const PROP_STROKE_DASHARRAY: u16 = 1 << 9;
const PROP_STROKE_DASHOFFSET: u16 = 1 << 10;
const PROP_COLOR: u16 = 1 << 11;
const PROP_VECTOR_EFFECT: u16 = 1 << 12;
const PROP_MASK_VALID: u16 = (1 << 13) - 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Unit {
    Number,
    Percent,
    Em,
    Ex,
    Pt,
    Pc,
    Mm,
    Cm,
    In,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Length {
    value: f32,
    unit: Unit,
}

impl Length {
    fn resolve(self, reference: f32) -> f32 {
        match self.unit {
            Unit::Number => self.value,
            Unit::Percent => self.value * 0.01 * reference,
            Unit::Em => self.value * 12.0,
            Unit::Ex => self.value * 6.0,
            Unit::Pt => self.value * 1.25,
            Unit::Pc => self.value * 15.0,
            Unit::Mm => self.value * 3.543_307,
            Unit::Cm => self.value * 35.433_07,
            Unit::In => self.value * 90.0,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Align {
    None,
    XMinYMin,
    XMidYMin,
    XMaxYMin,
    XMinYMid,
    XMidYMid,
    XMaxYMid,
    XMinYMax,
    XMidYMax,
    XMaxYMax,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum MeetOrSlice {
    Meet,
    Slice,
    None,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct ViewBox {
    min_x: f32,
    min_y: f32,
    width: f32,
    height: f32,
    align: Align,
    meet_or_slice: MeetOrSlice,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Brush {
    None,
    Solid(u32),
    CurrentColor,
    Unsupported,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum VectorEffect {
    Default,
    NonScalingStroke,
    Inherit,
    Uri,
}

#[derive(Clone, Debug)]
struct RootData {
    view_box: Option<ViewBox>,
    color: Option<u32>,
    bb_width: Option<Length>,
    bb_height: Option<Length>,
}

#[derive(Clone, Debug, Default)]
struct Presentation {
    fill: Option<Brush>,
    fill_opacity: Option<f32>,
    fill_rule: Option<PathFillType>,
    stroke: Option<Brush>,
    stroke_opacity: Option<f32>,
    stroke_width: Option<Length>,
    stroke_linecap: Option<paint::Cap>,
    stroke_linejoin: Option<paint::Join>,
    stroke_miterlimit: Option<f32>,
    stroke_dasharray: Option<Box<[Length]>>,
    stroke_dashoffset: Option<f32>,
    color: Option<u32>,
    vector_effect: Option<VectorEffect>,
}

#[derive(Clone, Debug)]
enum Shape {
    Group,
    Path(Option<Path>),
    Rect {
        x: Length,
        y: Length,
        width: Length,
        height: Length,
        rx: Option<Length>,
        ry: Option<Length>,
    },
    Circle {
        cx: Length,
        cy: Length,
        r: Length,
    },
    Line {
        x1: Length,
        y1: Length,
        x2: Length,
        y2: Length,
    },
    Ellipse {
        cx: Length,
        cy: Length,
        rx: Length,
        ry: Length,
    },
}

#[derive(Clone, Debug)]
struct Drawable {
    hidden: bool,
    opacity: f32,
    matrix: Option<[f32; 6]>,
    style: Presentation,
    shape: Shape,
}

#[derive(Clone, Debug)]
enum ElementKind {
    Root(RootData),
    Node(Drawable),
}

#[derive(Clone, Debug)]
pub(super) struct Element(ElementKind);

struct Reader<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, pos: 0 }
    }

    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let end = self.pos.checked_add(n)?;
        let slice = self.bytes.get(self.pos..end)?;
        self.pos = end;
        Some(slice)
    }

    fn u8(&mut self) -> Option<u8> {
        Some(self.take(1)?[0])
    }

    fn u16(&mut self) -> Option<u16> {
        Some(u16::from_le_bytes(self.take(2)?.try_into().ok()?))
    }

    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }

    fn f32(&mut self) -> Option<f32> {
        let value = f32::from_le_bytes(self.take(4)?.try_into().ok()?);
        value.is_finite().then_some(value)
    }

    fn length(&mut self) -> Option<Length> {
        let value = self.f32()?;
        let unit = match self.u8()? {
            0 => Unit::Number,
            1 => Unit::Percent,
            2 => Unit::Em,
            3 => Unit::Ex,
            4 => Unit::Pt,
            5 => Unit::Pc,
            6 => Unit::Mm,
            7 => Unit::Cm,
            8 => Unit::In,
            _ => return None,
        };
        Some(Length { value, unit })
    }

    fn brush(&mut self) -> Option<Brush> {
        match self.u8()? {
            0 => Some(Brush::None),
            1 => Some(Brush::Solid(self.u32()?)),
            2 => Some(Brush::CurrentColor),
            3 => Some(Brush::Unsupported),
            _ => None,
        }
    }

    fn finish(self) -> Option<()> {
        (self.pos == self.bytes.len()).then_some(())
    }
}

pub(super) fn decode(kind: u32, bytes: &[u8]) -> Option<Element> {
    let mut r = Reader::new(bytes);
    if r.u8()? != MAGIC || r.u8()? != VERSION {
        return None;
    }
    let node_kind = r.u8()?;
    let flags = r.u8()?;
    match (kind, node_kind) {
        (12, 0) => {
            if flags & !0x0f != 0 {
                return None;
            }
            let align = match r.u8()? {
                0 => Align::None,
                1 => Align::XMinYMin,
                2 => Align::XMidYMin,
                3 => Align::XMaxYMin,
                4 => Align::XMinYMid,
                5 => Align::XMidYMid,
                6 => Align::XMaxYMid,
                7 => Align::XMinYMax,
                8 => Align::XMidYMax,
                9 => Align::XMaxYMax,
                _ => return None,
            };
            let meet_or_slice = match r.u8()? {
                0 => MeetOrSlice::Meet,
                1 => MeetOrSlice::Slice,
                2 => MeetOrSlice::None,
                _ => return None,
            };
            if r.u16()? != 0 {
                return None;
            }
            let min_x = r.f32()?;
            let min_y = r.f32()?;
            let vb_width = r.f32()?;
            let vb_height = r.f32()?;
            let color_raw = r.u32()?;
            let bb_width = r.length()?;
            let bb_height = r.length()?;
            r.finish()?;
            let view_box = (flags & 1 != 0).then_some(ViewBox {
                min_x,
                min_y,
                width: vb_width,
                height: vb_height,
                align,
                meet_or_slice,
            });
            Some(Element(ElementKind::Root(RootData {
                view_box,
                color: (flags & 2 != 0).then_some(color_raw),
                bb_width: (flags & 4 != 0).then_some(bb_width),
                bb_height: (flags & 8 != 0).then_some(bb_height),
            })))
        }
        (13, 1..=6) => {
            if flags & !0x03 != 0 {
                return None;
            }
            let mask = r.u16()?;
            if mask & !PROP_MASK_VALID != 0 {
                return None;
            }
            let opacity = r.f32()?;
            if !(0.0..=1.0).contains(&opacity) {
                return None;
            }
            let matrix = if flags & 2 != 0 {
                Some([r.f32()?, r.f32()?, r.f32()?, r.f32()?, r.f32()?, r.f32()?])
            } else {
                None
            };
            let mut style = Presentation::default();
            if mask & PROP_FILL != 0 {
                style.fill = Some(r.brush()?);
            }
            if mask & PROP_FILL_OPACITY != 0 {
                let v = r.f32()?;
                if !(0.0..=1.0).contains(&v) {
                    return None;
                }
                style.fill_opacity = Some(v);
            }
            if mask & PROP_FILL_RULE != 0 {
                style.fill_rule = Some(match r.u8()? {
                    0 => PathFillType::EvenOdd,
                    1 => PathFillType::Winding,
                    _ => return None,
                });
            }
            if mask & PROP_STROKE != 0 {
                style.stroke = Some(r.brush()?);
            }
            if mask & PROP_STROKE_OPACITY != 0 {
                let v = r.f32()?;
                if !(0.0..=1.0).contains(&v) {
                    return None;
                }
                style.stroke_opacity = Some(v);
            }
            if mask & PROP_STROKE_WIDTH != 0 {
                style.stroke_width = Some(r.length()?);
            }
            if mask & PROP_STROKE_LINECAP != 0 {
                style.stroke_linecap = Some(match r.u8()? {
                    0 => paint::Cap::Butt,
                    1 => paint::Cap::Round,
                    2 => paint::Cap::Square,
                    _ => return None,
                });
            }
            if mask & PROP_STROKE_LINEJOIN != 0 {
                style.stroke_linejoin = Some(match r.u8()? {
                    0 => paint::Join::Miter,
                    1 => paint::Join::Round,
                    2 => paint::Join::Bevel,
                    _ => return None,
                });
            }
            if mask & PROP_STROKE_MITERLIMIT != 0 {
                style.stroke_miterlimit = Some(r.f32()?);
            }
            if mask & PROP_STROKE_DASHARRAY != 0 {
                let count = r.u16()? as usize;
                if count > MAX_DASH_COUNT {
                    return None;
                }
                let mut dashes = Vec::with_capacity(count);
                for _ in 0..count {
                    dashes.push(r.length()?);
                }
                style.stroke_dasharray = Some(dashes.into_boxed_slice());
            }
            if mask & PROP_STROKE_DASHOFFSET != 0 {
                style.stroke_dashoffset = Some(r.f32()?);
            }
            if mask & PROP_COLOR != 0 {
                style.color = Some(r.u32()?);
            }
            if mask & PROP_VECTOR_EFFECT != 0 {
                style.vector_effect = Some(match r.u8()? {
                    0 => VectorEffect::Default,
                    1 => VectorEffect::NonScalingStroke,
                    2 => VectorEffect::Inherit,
                    3 => VectorEffect::Uri,
                    _ => return None,
                });
            }
            let shape = match node_kind {
                1 => Shape::Group,
                2 => {
                    let len = r.u32()? as usize;
                    if len > MAX_PATH_BYTES {
                        return None;
                    }
                    let raw = r.take(len)?;
                    let d = std::str::from_utf8(raw).ok()?;
                    if d.as_bytes().contains(&0) {
                        return None;
                    }
                    let parsed = if d.is_empty() {
                        None
                    } else {
                        Path::from_svg(d)
                    };
                    Shape::Path(parsed)
                }
                3 => {
                    let rect_flags = r.u8()?;
                    if rect_flags & !0x03 != 0 {
                        return None;
                    }
                    let x = r.length()?;
                    let y = r.length()?;
                    let width = r.length()?;
                    let height = r.length()?;
                    let rx = if rect_flags & 1 != 0 {
                        Some(r.length()?)
                    } else {
                        None
                    };
                    let ry = if rect_flags & 2 != 0 {
                        Some(r.length()?)
                    } else {
                        None
                    };
                    Shape::Rect {
                        x,
                        y,
                        width,
                        height,
                        rx,
                        ry,
                    }
                }
                4 => Shape::Circle {
                    cx: r.length()?,
                    cy: r.length()?,
                    r: r.length()?,
                },
                5 => Shape::Line {
                    x1: r.length()?,
                    y1: r.length()?,
                    x2: r.length()?,
                    y2: r.length()?,
                },
                6 => Shape::Ellipse {
                    cx: r.length()?,
                    cy: r.length()?,
                    rx: r.length()?,
                    ry: r.length()?,
                },
                _ => return None,
            };
            r.finish()?;
            Some(Element(ElementKind::Node(Drawable {
                hidden: flags & 1 != 0,
                opacity,
                matrix,
                style,
                shape,
            })))
        }
        _ => None,
    }
}

#[derive(Clone, Copy)]
struct Viewport {
    w: f32,
    h: f32,
    diag: f32,
}

impl Viewport {
    fn new(w: f32, h: f32) -> Self {
        Self {
            w,
            h,
            diag: w.hypot(h) * std::f32::consts::FRAC_1_SQRT_2,
        }
    }
}

#[derive(Clone)]
struct PaintState {
    color: u32,
    fill: Brush,
    fill_opacity: f32,
    fill_rule: PathFillType,
    stroke: Brush,
    stroke_opacity: f32,
    stroke_width: Length,
    stroke_linecap: paint::Cap,
    stroke_linejoin: paint::Join,
    stroke_miterlimit: f32,
    stroke_dasharray: Box<[Length]>,
    stroke_dashoffset: f32,
    non_scaling_stroke: bool,
}

impl Default for PaintState {
    fn default() -> Self {
        Self {
            color: 0xff00_0000,
            fill: Brush::Solid(0xff00_0000),
            fill_opacity: 1.0,
            fill_rule: PathFillType::Winding,
            stroke: Brush::None,
            stroke_opacity: 1.0,
            stroke_width: Length {
                value: 1.0,
                unit: Unit::Number,
            },
            stroke_linecap: paint::Cap::Butt,
            stroke_linejoin: paint::Join::Miter,
            stroke_miterlimit: 4.0,
            stroke_dasharray: Box::new([]),
            stroke_dashoffset: 0.0,
            non_scaling_stroke: false,
        }
    }
}

impl PaintState {
    fn merge(&self, style: &Presentation) -> Self {
        Self {
            color: style.color.unwrap_or(self.color),
            fill: style.fill.unwrap_or(self.fill),
            fill_opacity: style.fill_opacity.unwrap_or(self.fill_opacity),
            fill_rule: style.fill_rule.unwrap_or(self.fill_rule),
            stroke: style.stroke.unwrap_or(self.stroke),
            stroke_opacity: style.stroke_opacity.unwrap_or(self.stroke_opacity),
            stroke_width: style.stroke_width.unwrap_or(self.stroke_width),
            stroke_linecap: style.stroke_linecap.unwrap_or(self.stroke_linecap),
            stroke_linejoin: style.stroke_linejoin.unwrap_or(self.stroke_linejoin),
            stroke_miterlimit: style.stroke_miterlimit.unwrap_or(self.stroke_miterlimit),
            stroke_dasharray: style
                .stroke_dasharray
                .clone()
                .unwrap_or_else(|| self.stroke_dasharray.clone()),
            stroke_dashoffset: style.stroke_dashoffset.unwrap_or(self.stroke_dashoffset),
            non_scaling_stroke: match style.vector_effect {
                Some(VectorEffect::NonScalingStroke) => true,
                Some(VectorEffect::Inherit) => self.non_scaling_stroke,
                _ => false,
            },
        }
    }
}

fn view_box_matrix(vb: ViewBox, bounds: Rect) -> Option<Matrix> {
    if vb.width <= 0.0 || vb.height <= 0.0 {
        return None;
    }
    let e_x = bounds.left;
    let e_y = bounds.top;
    let e_w = bounds.width();
    let e_h = bounds.height();
    let mut sx = e_w / vb.width;
    let mut sy = e_h / vb.height;
    let (tx, ty) = {
        if vb.align != Align::None {
            let s = match vb.meet_or_slice {
                MeetOrSlice::Meet | MeetOrSlice::None => sx.min(sy),
                MeetOrSlice::Slice => sx.max(sy),
            };
            sx = s;
            sy = s;
        }
        let mut tx = e_x - vb.min_x * sx;
        let mut ty = e_y - vb.min_y * sy;
        match vb.align {
            Align::XMidYMin | Align::XMidYMid | Align::XMidYMax => {
                tx += (e_w - vb.width * sx) * 0.5;
            }
            Align::XMaxYMin | Align::XMaxYMid | Align::XMaxYMax => {
                tx += e_w - vb.width * sx;
            }
            _ => {}
        }
        match vb.align {
            Align::XMinYMid | Align::XMidYMid | Align::XMaxYMid => {
                ty += (e_h - vb.height * sy) * 0.5;
            }
            Align::XMinYMax | Align::XMidYMax | Align::XMaxYMax => {
                ty += e_h - vb.height * sy;
            }
            _ => {}
        }
        (tx, ty)
    };
    if ![sx, sy, tx, ty].iter().all(|v| v.is_finite()) {
        return None;
    }
    Some(Matrix::from_affine(&[sx, 0.0, 0.0, sy, tx, ty]))
}

fn resolve_brush(brush: Brush, current_color: u32, opacity: f32) -> Option<Color> {
    let argb = match brush {
        Brush::Solid(c) => c,
        Brush::CurrentColor => current_color,
        Brush::None | Brush::Unsupported => return None,
    };
    let alpha = (((argb >> 24) & 0xff) as f32 * opacity.clamp(0.0, 1.0))
        .round()
        .clamp(0.0, 255.0) as u8;
    if alpha == 0 {
        return None;
    }
    Some(Color::from_argb(
        alpha,
        ((argb >> 16) & 0xff) as u8,
        ((argb >> 8) & 0xff) as u8,
        (argb & 0xff) as u8,
    ))
}

fn shape_path(shape: &Shape, viewport: Viewport) -> Option<Path> {
    match shape {
        Shape::Group => None,
        Shape::Path(path) => path.clone(),
        Shape::Rect {
            x,
            y,
            width,
            height,
            rx,
            ry,
        } => {
            let x = x.resolve(viewport.w);
            let y = y.resolve(viewport.h);
            let w = width.resolve(viewport.w);
            let h = height.resolve(viewport.h);
            if ![x, y, w, h].iter().all(|v| v.is_finite()) || w <= 0.0 || h <= 0.0 {
                return None;
            }
            let rect = Rect::from_xywh(x, y, w, h);
            match (rx, ry) {
                (None, None) => Some(Path::rect(rect, None)),
                (Some(rx), None) => {
                    let r = rx.resolve(viewport.w).max(0.0);
                    let rx = r.min(w * 0.5);
                    let ry = r.min(h * 0.5);
                    if rx > 0.0 && ry > 0.0 {
                        Some(Path::rrect(RRect::new_rect_xy(rect, rx, ry), None))
                    } else {
                        Some(Path::rect(rect, None))
                    }
                }
                (None, Some(ry)) => {
                    let r = ry.resolve(viewport.h).max(0.0);
                    let rx = r.min(w * 0.5);
                    let ry = r.min(h * 0.5);
                    if rx > 0.0 && ry > 0.0 {
                        Some(Path::rrect(RRect::new_rect_xy(rect, rx, ry), None))
                    } else {
                        Some(Path::rect(rect, None))
                    }
                }
                (Some(rx), Some(ry)) => {
                    let rx = rx.resolve(viewport.w).max(0.0).min(w * 0.5);
                    let ry = ry.resolve(viewport.h).max(0.0).min(h * 0.5);
                    if rx > 0.0 && ry > 0.0 {
                        Some(Path::rrect(RRect::new_rect_xy(rect, rx, ry), None))
                    } else {
                        Some(Path::rect(rect, None))
                    }
                }
            }
        }
        Shape::Circle { cx, cy, r } => {
            let cx = cx.resolve(viewport.w);
            let cy = cy.resolve(viewport.h);
            let r = r.resolve(viewport.diag);
            if ![cx, cy, r].iter().all(|v| v.is_finite()) || r <= 0.0 {
                return None;
            }
            Some(Path::circle((cx, cy), r, None))
        }
        Shape::Line { x1, y1, x2, y2 } => {
            let x1 = x1.resolve(viewport.w);
            let y1 = y1.resolve(viewport.h);
            let x2 = x2.resolve(viewport.w);
            let y2 = y2.resolve(viewport.h);
            if ![x1, y1, x2, y2].iter().all(|v| v.is_finite()) {
                return None;
            }
            Some(Path::line((x1, y1), (x2, y2)))
        }
        Shape::Ellipse { cx, cy, rx, ry } => {
            let cx = cx.resolve(viewport.w);
            let cy = cy.resolve(viewport.h);
            let rx = rx.resolve(viewport.w);
            let ry = ry.resolve(viewport.h);
            if ![cx, cy, rx, ry].iter().all(|v| v.is_finite()) || rx <= 0.0 || ry <= 0.0 {
                return None;
            }
            Some(Path::oval(
                Rect::from_xywh(cx - rx, cy - ry, rx * 2.0, ry * 2.0),
                None,
            ))
        }
    }
}

fn build_dash(dashes: &[Length], offset: f32, viewport: Viewport) -> Option<PathEffect> {
    if dashes.is_empty() || !offset.is_finite() {
        return None;
    }
    let mut intervals = Vec::with_capacity(if dashes.len() % 2 == 1 {
        dashes.len() * 2
    } else {
        dashes.len()
    });
    let mut sum = 0.0f32;
    for &entry in dashes {
        let v = entry.resolve(viewport.diag);
        if !v.is_finite() || v < 0.0 {
            return None;
        }
        sum += v;
        intervals.push(v);
    }
    if sum <= 0.0 {
        return None;
    }
    if intervals.len() % 2 == 1 {
        let len = intervals.len();
        intervals.extend_from_within(..len);
    }
    PathEffect::dash(&intervals, offset)
}

impl Scene {
    pub(super) fn draw_svg(&self, tag: i32, c: &Canvas, bounds: Rect) {
        if !bounds.is_finite() || bounds.width() <= 0.0 || bounds.height() <= 0.0 {
            return;
        }
        let Some(node) = self.nodes.get(&tag) else {
            return;
        };
        self.draw_svg_root(node, c, bounds, PaintState::default(), Matrix::i(), 0);
    }

    fn draw_svg_root(
        &self,
        node: &super::Node,
        c: &Canvas,
        bounds: Rect,
        mut state: PaintState,
        parent_ctm: &Matrix,
        depth: usize,
    ) {
        if depth >= MAX_SVG_DEPTH || bounds.width() <= 0.0 || bounds.height() <= 0.0 {
            return;
        }
        let Some(Element(ElementKind::Root(root))) = node.svg.as_deref() else {
            return;
        };
        if let Some(color) = root.color {
            state.color = color;
        }
        let (vb_matrix, viewport) = match root.view_box {
            Some(vb) => {
                let Some(m) = view_box_matrix(vb, bounds) else {
                    return;
                };
                (m, Viewport::new(vb.width, vb.height))
            }
            None => (
                Matrix::translate((bounds.left, bounds.top)),
                Viewport::new(bounds.width(), bounds.height()),
            ),
        };
        let next_ctm = Matrix::concat(parent_ctm, &vb_matrix);
        c.save();
        c.clip_rect(bounds, None, true);
        c.concat(&vb_matrix);
        for &child in &node.children {
            self.draw_svg_child(child, c, &state, viewport, &next_ctm, depth + 1);
        }
        c.restore();
    }

    fn draw_svg_child(
        &self,
        tag: i32,
        c: &Canvas,
        state: &PaintState,
        viewport: Viewport,
        svg_ctm: &Matrix,
        depth: usize,
    ) {
        if depth >= MAX_SVG_DEPTH {
            return;
        }
        let Some(node) = self.nodes.get(&tag) else {
            return;
        };
        let Some(element) = node.svg.as_deref() else {
            return;
        };
        match &element.0 {
            ElementKind::Root(root) => {
                if node.data.opacity <= 0.0 {
                    return;
                }
                let w = root
                    .bb_width
                    .map(|l| l.resolve(viewport.w))
                    .filter(|&v| v.is_finite() && v > 0.0)
                    .unwrap_or({
                        if node.data.layout.w > 0.0 {
                            node.data.layout.w
                        } else {
                            viewport.w
                        }
                    });
                let h = root
                    .bb_height
                    .map(|l| l.resolve(viewport.h))
                    .filter(|&v| v.is_finite() && v > 0.0)
                    .unwrap_or({
                        if node.data.layout.h > 0.0 {
                            node.data.layout.h
                        } else {
                            viewport.h
                        }
                    });
                c.save();
                let layered = node.data.opacity < 1.0;
                if layered {
                    c.save_layer_alpha_f(None, node.data.opacity);
                }
                self.draw_svg_root(
                    node,
                    c,
                    Rect::from_wh(w, h),
                    state.clone(),
                    svg_ctm,
                    depth + 1,
                );
                if layered {
                    c.restore();
                }
                c.restore();
            }
            ElementKind::Node(d) => {
                if d.hidden || d.opacity <= 0.0 {
                    return;
                }
                let next_state = state.merge(&d.style);
                c.save();
                let mut next_ctm = *svg_ctm;
                if let Some(affine) = d.matrix {
                    let m = Matrix::from_affine(&affine);
                    c.concat(&m);
                    next_ctm = Matrix::concat(&next_ctm, &m);
                }
                let layered = d.opacity < 1.0;
                if layered {
                    c.save_layer_alpha_f(None, d.opacity);
                }
                match &d.shape {
                    Shape::Group => {
                        for &child in &node.children {
                            self.draw_svg_child(
                                child,
                                c,
                                &next_state,
                                viewport,
                                &next_ctm,
                                depth + 1,
                            );
                        }
                    }
                    shape => {
                        if let Some(path) = shape_path(shape, viewport) {
                            if let Some(fill_color) = resolve_brush(
                                next_state.fill,
                                next_state.color,
                                next_state.fill_opacity,
                            ) {
                                let fill_path = path.with_fill_type(next_state.fill_rule);
                                let mut paint = Paint::default();
                                paint
                                    .set_anti_alias(true)
                                    .set_style(paint::Style::Fill)
                                    .set_color(fill_color);
                                c.draw_path(&fill_path, &paint);
                            }
                            if let Some(stroke_color) = resolve_brush(
                                next_state.stroke,
                                next_state.color,
                                next_state.stroke_opacity,
                            ) {
                                let width = next_state.stroke_width.resolve(viewport.diag);
                                if width.is_finite() && width > 0.0 {
                                    let mut paint = Paint::default();
                                    paint
                                        .set_anti_alias(true)
                                        .set_style(paint::Style::Stroke)
                                        .set_color(stroke_color)
                                        .set_stroke_width(width)
                                        .set_stroke_cap(next_state.stroke_linecap)
                                        .set_stroke_join(next_state.stroke_linejoin)
                                        .set_stroke_miter(if next_state.stroke_miterlimit >= 1.0 {
                                            next_state.stroke_miterlimit
                                        } else {
                                            4.0
                                        });
                                    if let Some(effect) = build_dash(
                                        &next_state.stroke_dasharray,
                                        next_state.stroke_dashoffset,
                                        viewport,
                                    ) {
                                        paint.set_path_effect(effect);
                                    }
                                    if next_state.non_scaling_stroke {
                                        if let Some(inv) = next_ctm.invert() {
                                            c.save();
                                            c.concat(&inv);
                                            let transformed = path.make_transform(&next_ctm);
                                            c.draw_path(&transformed, &paint);
                                            c.restore();
                                        }
                                    } else {
                                        c.draw_path(&path, &paint);
                                    }
                                }
                            }
                        }
                    }
                }
                if layered {
                    c.restore();
                }
                c.restore();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn root_bytes(flags: u8, align: u8, mos: u8, vb: [f32; 4], color: u32) -> Vec<u8> {
        let mut out = vec![MAGIC, VERSION, 0, flags, align, mos, 0, 0];
        for v in vb {
            out.extend_from_slice(&v.to_le_bytes());
        }
        out.extend_from_slice(&color.to_le_bytes());
        out.extend_from_slice(&0.0f32.to_le_bytes());
        out.push(0);
        out.extend_from_slice(&0.0f32.to_le_bytes());
        out.push(0);
        out
    }

    #[test]
    fn decode_validates_headers_and_bounds() {
        let valid = root_bytes(3, 5, 0, [0.0, 0.0, 100.0, 100.0], 0xff112233);
        let Element(ElementKind::Root(root)) = decode(12, &valid).unwrap() else {
            panic!("expected root");
        };
        assert_eq!(root.color, Some(0xff112233));
        assert_eq!(root.view_box.unwrap().align, Align::XMidYMid);
        assert!(decode(13, &valid).is_none());
        let mut trailing = valid.clone();
        trailing.push(0);
        assert!(decode(12, &trailing).is_none());
        let bad_nan = root_bytes(1, 5, 0, [f32::NAN, 0.0, 10.0, 10.0], 0);
        assert!(decode(12, &bad_nan).is_none());
    }

    #[test]
    fn decode_rejects_nul_in_path_and_invalid_masks() {
        let mut path = vec![MAGIC, VERSION, 2, 0];
        path.extend_from_slice(&0u16.to_le_bytes());
        path.extend_from_slice(&1.0f32.to_le_bytes());
        path.extend_from_slice(&3u32.to_le_bytes());
        path.extend_from_slice(b"M\x000");
        assert!(decode(13, &path).is_none());

        let mut ok_path = vec![MAGIC, VERSION, 2, 0];
        ok_path.extend_from_slice(&0u16.to_le_bytes());
        ok_path.extend_from_slice(&1.0f32.to_le_bytes());
        ok_path.extend_from_slice(&14u32.to_le_bytes());
        ok_path.extend_from_slice(b"M0 0 L10 10 Z ");
        assert!(decode(13, &ok_path).is_some());

        let mut bad_mask = vec![MAGIC, VERSION, 1, 0];
        bad_mask.extend_from_slice(&0x8000u16.to_le_bytes());
        bad_mask.extend_from_slice(&1.0f32.to_le_bytes());
        assert!(decode(13, &bad_mask).is_none());
    }

    #[test]
    fn view_box_meet_slice_and_none_transforms() {
        let bounds = Rect::from_wh(200.0, 100.0);
        let meet = view_box_matrix(
            ViewBox {
                min_x: 0.0,
                min_y: 0.0,
                width: 100.0,
                height: 100.0,
                align: Align::XMidYMid,
                meet_or_slice: MeetOrSlice::Meet,
            },
            bounds,
        )
        .unwrap();
        assert_eq!(meet.map_point((0.0, 0.0)), (50.0, 0.0).into());
        assert_eq!(meet.map_point((100.0, 100.0)), (150.0, 100.0).into());

        for scale in [1., 3.] {
            let centered = view_box_matrix(
                ViewBox {
                    min_x: 10.,
                    min_y: 20.,
                    width: 100.,
                    height: 100.,
                    align: Align::XMidYMid,
                    meet_or_slice: MeetOrSlice::None,
                },
                Rect::from_wh(200. * scale, 100. * scale),
            )
            .unwrap();
            assert_eq!(centered.map_point((10., 20.)), (50. * scale, 0.).into());
        }
        let slice = view_box_matrix(
            ViewBox {
                min_x: 0.0,
                min_y: 0.0,
                width: 100.0,
                height: 100.0,
                align: Align::XMidYMid,
                meet_or_slice: MeetOrSlice::Slice,
            },
            bounds,
        )
        .unwrap();
        assert_eq!(slice.map_point((0.0, 0.0)), (0.0, -50.0).into());
        assert_eq!(slice.map_point((100.0, 100.0)), (200.0, 150.0).into());

        let none = view_box_matrix(
            ViewBox {
                min_x: 10.0,
                min_y: 20.0,
                width: 100.0,
                height: 50.0,
                align: Align::None,
                meet_or_slice: MeetOrSlice::Meet,
            },
            bounds,
        )
        .unwrap();
        assert_eq!(none.map_point((10.0, 20.0)), (0.0, 0.0).into());
        assert_eq!(none.map_point((110.0, 70.0)), (200.0, 100.0).into());

        assert!(
            view_box_matrix(
                ViewBox {
                    min_x: 0.0,
                    min_y: 0.0,
                    width: 0.0,
                    height: 100.0,
                    align: Align::XMidYMid,
                    meet_or_slice: MeetOrSlice::Meet,
                },
                bounds
            )
            .is_none()
        );
    }
}
