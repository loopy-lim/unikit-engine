mod tiles;
use super::color;
use skia_safe::{
    BlurStyle, Canvas, ClipOp, Color4f, MaskFilter, Matrix, Paint, PathBuilder, PathFillType,
    Point, RRect, Rect, TileMode,
    gradient::{self, Colors, Gradient, Interpolation, interpolation::InPremul},
};
use std::f32::consts::LN_2;

const VERSION: u8 = 1;
const MAX_SHADOWS: u8 = 32;
const MAX_GRADIENTS: u8 = 16;
const MAX_STOPS: u8 = 64;
const MAX_BLUR: f32 = 1024.;
const MAX_EXTENT: f32 = 65536.;
const MAX_POSITION: f32 = 1e6;
const INTERPOLATION: Interpolation = Interpolation {
    in_premul: InPremul::Yes,
    color_space: gradient::interpolation::ColorSpace::Destination,
    hue_method: gradient::interpolation::HueMethod::Shorter,
};
type Ramp = (Color4f, f32);

#[derive(Clone, Copy, Debug, PartialEq)]
struct Shadow {
    x: f32,
    y: f32,
    blur: f32,
    spread: f32,
    rgba: u32,
    inset: bool,
}
#[derive(Clone, Copy, Debug, PartialEq)]
enum Unit {
    Point,
    Percent,
}
#[derive(Clone, Copy, Debug, PartialEq)]
struct Stop {
    rgba: u32,
    colored: bool,
    position: Option<(f32, Unit)>,
}
#[derive(Clone, Copy, Debug, PartialEq)]
enum Corner {
    TopRight,
    BottomRight,
    TopLeft,
    BottomLeft,
}
#[derive(Clone, Copy, Debug, PartialEq)]
enum Direction {
    Angle(f32),
    Corner(Corner),
}
#[derive(Clone, Copy, Debug, PartialEq)]
enum Keyword {
    ClosestSide,
    FarthestSide,
    ClosestCorner,
    FarthestCorner,
}
#[derive(Clone, Copy, Debug, PartialEq)]
enum Extent {
    Keyword(Keyword),
    Explicit((f32, Unit), (f32, Unit)),
}
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Position {
    top: Option<(f32, Unit)>,
    bottom: Option<(f32, Unit)>,
    left: Option<(f32, Unit)>,
    right: Option<(f32, Unit)>,
}
#[derive(Clone, Debug, PartialEq)]
enum Layer {
    Linear {
        direction: Direction,
        stops: Box<[Stop]>,
    },
    Radial {
        circle: bool,
        size: Extent,
        position: Position,
        stops: Box<[Stop]>,
    },
}
#[derive(Debug, PartialEq)]
struct Background {
    layer: Layer,
    tile: Option<tiles::Tile>,
}
#[derive(Debug, PartialEq)]
pub(super) struct Effects {
    border: [f32; 4],
    shadows: Box<[Shadow]>,
    layers: Box<[Background]>,
}

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}
impl Reader<'_> {
    fn take(&mut self, count: usize) -> Option<&[u8]> {
        let slice = self.bytes.get(self.at..self.at.checked_add(count)?)?;
        self.at += count;
        Some(slice)
    }
    fn u8(&mut self) -> Option<u8> {
        Some(self.take(1)?[0])
    }
    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }
    fn range(&mut self, low: f32, high: f32) -> Option<f32> {
        let value = f32::from_le_bytes(self.take(4)?.try_into().ok()?);
        (low..=high).contains(&value).then_some(value)
    }
    fn unit(&mut self) -> Option<(f32, Unit)> {
        let value = self.range(-MAX_EXTENT, MAX_EXTENT)?;
        Some((
            value,
            match self.u8()? {
                1 => Unit::Point,
                2 => Unit::Percent,
                _ => return None,
            },
        ))
    }
    fn stops(&mut self) -> Option<Box<[Stop]>> {
        let count = self.u8()?;
        if count == 0 || count > MAX_STOPS {
            return None;
        }
        (0..count)
            .map(|_| {
                let rgba = self.u32()?;
                let colored = self.u8()?;
                let unit = self.u8()?;
                let value = self.range(-MAX_POSITION, MAX_POSITION)?;
                let position = match unit {
                    0 => None,
                    1 => Some(Unit::Point),
                    2 => Some(Unit::Percent),
                    _ => return None,
                };
                (colored <= 1).then(|| Stop {
                    rgba,
                    colored: colored == 1,
                    position: position.map(|unit| (value, unit)),
                })
            })
            .collect()
    }
    fn background(&mut self) -> Option<Background> {
        let kind = self.u8()?;
        let tile = match kind {
            0 | 1 => None,
            2 | 3 => Some(tiles::Tile::read(self)?),
            _ => return None,
        };
        Some(Background {
            layer: self.layer(kind & 1)?,
            tile,
        })
    }
    fn layer(&mut self, kind: u8) -> Option<Layer> {
        let detail = self.u8()?;
        let degrees = self.range(-MAX_POSITION, MAX_POSITION)?;
        match kind {
            0 => Some(Layer::Linear {
                direction: match detail {
                    0 => Direction::Angle(degrees),
                    1 => Direction::Corner(Corner::TopRight),
                    2 => Direction::Corner(Corner::BottomRight),
                    3 => Direction::Corner(Corner::TopLeft),
                    4 => Direction::Corner(Corner::BottomLeft),
                    _ => return None,
                },
                stops: self.stops()?,
            }),
            1 if detail == 0 && degrees == 0. => {
                let circle = match self.u8()? {
                    0 => false,
                    1 => true,
                    _ => return None,
                };
                let size = match self.u8()? {
                    keyword @ 0..=3 => Extent::Keyword(match keyword {
                        0 => Keyword::ClosestSide,
                        1 => Keyword::FarthestSide,
                        2 => Keyword::ClosestCorner,
                        _ => Keyword::FarthestCorner,
                    }),
                    4 => {
                        let x = self.unit()?;
                        let y = self.unit()?;
                        if x.0 < 0. || y.0 < 0. {
                            return None;
                        }
                        Extent::Explicit(x, y)
                    }
                    _ => return None,
                };
                let mask = self.u8()?;
                if mask > 15 {
                    return None;
                }
                let mut position = Position::default();
                for (bit, slot) in [
                    (1, &mut position.top),
                    (2, &mut position.bottom),
                    (4, &mut position.left),
                    (8, &mut position.right),
                ] {
                    if mask & bit != 0 {
                        *slot = Some(self.unit()?);
                    }
                }
                Some(Layer::Radial {
                    circle,
                    size,
                    position,
                    stops: self.stops()?,
                })
            }
            _ => None,
        }
    }
}

pub(super) fn decode(bytes: &[u8]) -> Option<Effects> {
    let mut r = Reader { bytes, at: 0 };
    let (shadows, layers) = match [r.u8()?, r.u8()?, r.u8()?, r.u8()?] {
        [VERSION, shadows, layers, 0] if shadows <= MAX_SHADOWS && layers <= MAX_GRADIENTS => {
            (shadows, layers)
        }
        _ => return None,
    };
    let mut border = [0.; 4];
    for edge in &mut border {
        *edge = r.range(0., MAX_EXTENT)?;
    }
    let shadows = (0..shadows)
        .map(|_| {
            Some(Shadow {
                x: r.range(-MAX_EXTENT, MAX_EXTENT)?,
                y: r.range(-MAX_EXTENT, MAX_EXTENT)?,
                blur: r.range(0., MAX_BLUR)?,
                spread: r.range(-MAX_EXTENT, MAX_EXTENT)?,
                rgba: r.u32()?,
                inset: match r.u8()? {
                    0 => false,
                    1 => true,
                    _ => return None,
                },
            })
        })
        .collect::<Option<Box<[Shadow]>>>()?;
    let layers = (0..layers)
        .map(|_| r.background())
        .collect::<Option<Box<[Background]>>>()?;
    (r.at == bytes.len()).then_some(Effects {
        border,
        shadows,
        layers,
    })
}

fn antialias(c: &Canvas, shape: &RRect) -> bool {
    let (device, aligned) = c.local_to_device_as_3x3().map_rect(shape.bounds());
    !shape.is_rect() || !aligned || device.width() < 1. || device.height() < 1.
}
fn blur(paint: &mut Paint, radius: f32) {
    if radius > 0. {
        paint.set_mask_filter(MaskFilter::blur(BlurStyle::Normal, radius * 0.5, true));
    }
}
fn fit(size: f32, start: f32, end: f32) -> (f32, f32) {
    if start + end > size {
        (size * start / (start + end), 0.)
    } else {
        (start, size - start - end)
    }
}
fn padding(shape: &RRect, [top, right, bottom, left]: [f32; 4]) -> Option<RRect> {
    let outer = *shape.bounds();
    let (x, w) = fit(outer.width(), left, right);
    let (y, h) = fit(outer.height(), top, bottom);
    let inner = Rect::from_xywh(outer.left + x, outer.top + y, w, h);
    if inner.is_empty() {
        return None;
    }
    let radii = std::array::from_fn(|i| {
        let r = shape.radii_ref()[i];
        let dx = if i == 0 || i == 3 { left } else { right };
        let dy = if i < 2 { top } else { bottom };
        Point::new((r.x - dx).max(0.), (r.y - dy).max(0.))
    });
    Some(RRect::new_rect_radii(inner, &radii))
}
fn inner_shadow(c: &Canvas, area: &RRect, shadow: &Shadow) {
    let mut paint = Paint::default();
    paint.set_anti_alias(true).set_color(color(shadow.rgba));
    let clear = area
        .with_inset((shadow.spread, shadow.spread))
        .with_offset((shadow.x, shadow.y));
    if clear.is_empty() {
        c.draw_rrect(*area, &paint);
        return;
    }
    blur(&mut paint, shadow.blur);
    let margin = shadow.blur * 1.5 + 1.;
    let outer = Rect::join2(area.with_outset((margin, margin)).bounds(), clear.bounds());
    let ring = PathBuilder::new()
        .add_rect(outer, None, None)
        .add_rrect(clear, None, None)
        .detach()
        .with_fill_type(PathFillType::EvenOdd);
    c.draw_path(&ring, &paint);
}

fn resolve((value, unit): (f32, Unit), reference: f32) -> f32 {
    match unit {
        Unit::Point => value,
        Unit::Percent => value * reference / 100.,
    }
}
fn tint(rgba: u32) -> Color4f {
    let channel = |shift: u32| f32::from((rgba >> shift) as u8) / 255.;
    Color4f::new(channel(24), channel(16), channel(8), channel(0))
}
fn mix(a: Color4f, b: Color4f, weight: f32) -> Color4f {
    let lerp = |x: f32, y: f32| x + (y - x) * weight;
    let alpha = lerp(a.a, b.a);
    if alpha <= 0. {
        return Color4f::new(0., 0., 0., 0.);
    }
    Color4f::new(
        lerp(a.r * a.a, b.r * b.a) / alpha,
        lerp(a.g * a.a, b.g * b.a) / alpha,
        lerp(a.b * a.a, b.b * b.a) / alpha,
        alpha,
    )
}
fn blend(before: Ramp, after: Ramp, at: f32) -> Color4f {
    mix(
        before.0,
        after.0,
        if after.1 > before.1 {
            (at - before.1) / (after.1 - before.1)
        } else {
            1.
        },
    )
}
fn hint(ramp: &mut Vec<Ramp>, left: Ramp, right: Ramp, at: f32) {
    let (from, to) = (left.1, right.1);
    let (before, after) = (at - from, to - at);
    if before < 1e-6 {
        ramp.push((right.0, at));
    } else if after < 1e-6 {
        ramp.push((left.0, at));
    } else {
        let total = before + after;
        let power = -LN_2 / (before / total).ln();
        let mut samples = Vec::with_capacity(9);
        if before > after {
            for step in 0..7 {
                samples.push(from + before * (7 + step) as f32 / 13.);
            }
            samples.extend([at + after / 3., at + after * 2. / 3.]);
        } else {
            samples.extend([from + before / 3., from + before * 2. / 3.]);
            for step in 0..7 {
                samples.push(at + after * step as f32 / 13.);
            }
        }
        for sample in samples {
            ramp.push((
                mix(left.0, right.0, ((sample - from) / total).powf(power)),
                sample,
            ));
        }
    }
}
fn fixed(stops: &[Stop], unit: f32) -> Option<Vec<Ramp>> {
    let mut position: Vec<Option<f32>> = stops
        .iter()
        .map(|stop| {
            stop.position.map(|(value, kind)| match kind {
                Unit::Point => {
                    if unit > 0. {
                        value / unit
                    } else {
                        0.
                    }
                }
                Unit::Percent => value / 100.,
            })
        })
        .collect();
    position.first_mut()?.get_or_insert(0.);
    position.last_mut()?.get_or_insert(1.);
    let mut largest = f32::NEG_INFINITY;
    for slot in position.iter_mut().flatten() {
        if *slot < largest {
            *slot = largest;
        } else {
            largest = *slot;
        }
    }
    let mut defined = 0;
    for i in 1..position.len() {
        let Some(end) = position[i] else {
            continue;
        };
        let start = position[defined]?;
        let step = (end - start) / (i - defined) as f32;
        for (j, slot) in position[defined + 1..i].iter_mut().enumerate() {
            *slot = Some(start + step * (j + 1) as f32);
        }
        defined = i;
    }
    let mut ramp = Vec::with_capacity(position.len() + 8);
    for (i, stop) in stops.iter().enumerate() {
        let at = position[i]?;
        if stop.colored {
            ramp.push((tint(stop.rgba), at));
            continue;
        }
        let left = ramp.last().copied()?;
        let next = stops.get(i + 1)?;
        if !next.colored || stop.position.is_none() {
            return None;
        }
        hint(&mut ramp, left, (tint(next.rgba), position[i + 1]?), at);
    }
    Some(ramp)
}
fn clipped(ramp: Vec<Ramp>, end: f32) -> (Vec<Color4f>, Vec<f32>) {
    let last = ramp.len() - 1;
    let solid = |color| vec![(color, 0.), (color, end)];
    let mut kept = Vec::new();
    if ramp[last].1 < 0. {
        kept = solid(ramp[last].0);
    } else if ramp[0].1 > end {
        kept = solid(ramp[0].0);
    } else {
        let low = ramp.iter().position(|stop| stop.1 >= 0.).unwrap_or(last);
        let high = ramp.iter().rposition(|stop| stop.1 <= end).unwrap_or(0);
        kept.reserve(high + 2);
        if ramp[low].1 > 0. {
            kept.push((
                if low > 0 {
                    blend(ramp[low - 1], ramp[low], 0.)
                } else {
                    ramp[low].0
                },
                0.,
            ));
        }
        if low <= high {
            kept.extend_from_slice(&ramp[low..=high]);
        }
        if ramp[high].1 < end {
            kept.push((
                if high < last {
                    blend(ramp[high], ramp[high + 1], end)
                } else {
                    ramp[high].0
                },
                end,
            ));
        }
    }
    kept.into_iter().unzip()
}
fn corner_degrees(corner: Corner, w: f32, h: f32) -> f32 {
    let tilt = h.atan2(w).to_degrees();
    match corner {
        Corner::TopRight => tilt,
        Corner::BottomRight => 180. - tilt,
        Corner::BottomLeft => 180. + tilt,
        Corner::TopLeft => 360. - tilt,
    }
}
fn radii(size: Extent, circle: bool, cx: f32, cy: f32, w: f32, h: f32) -> (f32, f32) {
    let pick = |closest: bool, a: f32, b: f32| if closest { a.min(b) } else { a.max(b) };
    match size {
        Extent::Explicit(x, y) => {
            let (rx, ry) = (resolve(x, w), resolve(y, h));
            if circle {
                (rx.max(ry), rx.max(ry))
            } else {
                (rx, ry)
            }
        }
        Extent::Keyword(keyword) => {
            let closest = matches!(keyword, Keyword::ClosestSide | Keyword::ClosestCorner);
            let (rx, ry) = (
                pick(closest, cx.abs(), (w - cx).abs()),
                pick(closest, cy.abs(), (h - cy).abs()),
            );
            if !matches!(keyword, Keyword::ClosestCorner | Keyword::FarthestCorner) {
                if circle {
                    (pick(closest, rx, ry), pick(closest, rx, ry))
                } else {
                    (rx, ry)
                }
            } else if circle {
                let distance = rx.hypot(ry);
                (distance, distance)
            } else {
                (rx * std::f32::consts::SQRT_2, ry * std::f32::consts::SQRT_2)
            }
        }
    }
}
fn linear_paint(direction: Direction, stops: &[Stop], area: &Rect) -> Option<Paint> {
    let (w, h) = (area.width(), area.height());
    let degrees = match direction {
        Direction::Angle(degrees) => degrees,
        Direction::Corner(corner) => corner_degrees(corner, w, h),
    };
    let (sin, cos) = degrees.rem_euclid(360.).to_radians().sin_cos();
    let half = ((w * sin).abs() + (h * cos).abs()) * 0.5;
    let (cx, cy) = (area.left + w * 0.5, area.top + h * 0.5);
    let (colors, positions) = clipped(fixed(stops, half * 2.)?, 1.);
    let mut paint = Paint::default();
    paint.set_shader(gradient::shaders::linear_gradient(
        (
            (cx - sin * half, cy + cos * half),
            (cx + sin * half, cy - cos * half),
        ),
        &Gradient::new(
            Colors::new(&colors, Some(&positions), TileMode::Clamp, None),
            INTERPOLATION,
        ),
        None,
    )?);
    Some(paint)
}
fn radial_paint(
    circle: bool,
    size: Extent,
    position: &Position,
    stops: &[Stop],
    area: &Rect,
) -> Option<Paint> {
    let (w, h) = (area.width(), area.height());
    let axis = |leading, trailing, size| match (leading, trailing) {
        (Some(value), _) => resolve(value, size),
        (None, Some(value)) => size - resolve(value, size),
        (None, None) => size * 0.5,
    };
    let (cx, cy) = (
        area.left + axis(position.left, position.right, w),
        area.top + axis(position.top, position.bottom, h),
    );
    let (rx, ry) = radii(size, circle, cx - area.left, cy - area.top, w, h);
    let (rx, ry) = (rx.max(0.), ry.max(0.));
    let ramp = fixed(stops, rx)?;
    let scale = ramp.last()?.1.max(1.);
    let (colors, positions) = clipped(ramp, scale);
    let (rx, ry) = (rx * scale, ry * scale);
    let mut paint = Paint::default();
    if !(rx > 1e-3 && ry > 1e-3) {
        paint.set_color(colors[colors.len() - 1].to_color());
        return Some(paint);
    }
    let positions: Vec<f32> = positions.iter().map(|at| at / scale).collect();
    let mut squash = Matrix::default();
    squash.pre_scale((1., ry / rx), Some(Point::new(cx, cy)));
    paint.set_shader(gradient::shaders::radial_gradient(
        ((cx, cy), rx),
        &Gradient::new(
            Colors::new(&colors, Some(&positions), TileMode::Clamp, None),
            INTERPOLATION,
        ),
        Some(&squash),
    )?);
    Some(paint)
}
fn layer_paint(layer: &Layer, area: &Rect) -> Option<Paint> {
    match layer {
        Layer::Linear { direction, stops } => linear_paint(*direction, stops, area),
        Layer::Radial {
            circle,
            size,
            position,
            stops,
        } => radial_paint(*circle, *size, position, stops, area),
    }
}

impl Effects {
    #[cfg(any(feature = "runtime", test))]
    pub(super) fn expand_bounds(&self, bounds: &mut Rect, local: Rect, transform: &Matrix) {
        for shadow in self.shadows.iter().filter(|shadow| !shadow.inset) {
            let spread = shadow.spread.max(0.);
            let mut cast = local;
            cast.outset((spread, spread));
            cast.offset((shadow.x, shadow.y));
            let mut projected = transform.map_rect(cast).0;
            let margin = transform.max_scale() * shadow.blur * 1.5;
            projected.outset((margin, margin));
            bounds.join(projected);
        }
    }
    pub(super) fn draw_outer(&self, c: &Canvas, shape: RRect) {
        if !self.shadows.iter().any(|shadow| !shadow.inset) {
            return;
        }
        let aa = antialias(c, &shape);
        c.save();
        c.clip_rrect(shape, ClipOp::Difference, aa);
        for shadow in self.shadows.iter().rev().filter(|shadow| !shadow.inset) {
            let mut paint = Paint::default();
            paint
                .set_anti_alias(aa || shadow.blur > 0.)
                .set_color(color(shadow.rgba));
            blur(&mut paint, shadow.blur);
            let cast = shape
                .with_inset((-shadow.spread, -shadow.spread))
                .with_offset((shadow.x, shadow.y));
            c.draw_rrect(cast, &paint);
        }
        c.restore();
    }
    pub(super) fn draw_inner(&self, c: &Canvas, shape: RRect) {
        let inset = self.shadows.iter().any(|shadow| shadow.inset);
        if self.layers.is_empty() && !inset {
            return;
        }
        c.save();
        c.clip_rrect(shape, None, antialias(c, &shape));
        if let Some(area) = padding(&shape, self.border) {
            let bounds = *area.bounds();
            for Background { layer, tile } in self.layers.iter().rev() {
                if let Some(tile) = tile {
                    tile.draw(c, layer, bounds);
                } else if let Some(paint) = layer_paint(layer, &bounds) {
                    c.draw_rect(bounds, &paint);
                }
            }
            if inset {
                c.clip_rrect(area, None, antialias(c, &area));
                for shadow in self.shadows.iter().rev().filter(|shadow| shadow.inset) {
                    inner_shadow(c, &area, shadow);
                }
            }
        }
        c.restore();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use skia_safe::{Color, Surface, surfaces};

    const RED: u32 = 0xff0000ff;
    const GREEN: u32 = 0x00ff00ff;
    const BLUE: u32 = 0x0000ffff;
    const BLACK: u32 = 0x000000ff;
    const WHITE: (u8, u8, u8) = (255, 255, 255);
    type Pair = (Option<u32>, Option<(f32, u8)>);
    type Stops = [Pair];

    #[derive(Clone, Default)]
    struct Blob(Vec<u8>);
    impl Blob {
        fn bytes(mut self, bytes: &[u8]) -> Self {
            self.0.extend_from_slice(bytes);
            self
        }
        fn u8(self, value: u8) -> Self {
            self.bytes(&[value])
        }
        fn f32(self, value: f32) -> Self {
            self.bytes(&value.to_le_bytes())
        }
        fn u32(self, value: u32) -> Self {
            self.bytes(&value.to_le_bytes())
        }
        fn header(self, shadows: u8, layers: u8, border: f32) -> Self {
            self.u8(1)
                .u8(shadows)
                .u8(layers)
                .u8(0)
                .f32(border)
                .f32(border)
                .f32(border)
                .f32(border)
        }
        fn shadow(self, x: f32, y: f32, blur: f32, spread: f32, rgba: u32) -> Self {
            self.f32(x).f32(y).f32(blur).f32(spread).u32(rgba).u8(0)
        }
        fn inset(self, x: f32, y: f32, blur: f32, spread: f32, rgba: u32) -> Self {
            self.f32(x).f32(y).f32(blur).f32(spread).u32(rgba).u8(1)
        }
        fn linear(self, detail: u8, degrees: f32, stops: &Stops) -> Self {
            self.u8(0).u8(detail).f32(degrees).stops(stops)
        }
        fn radial(self, circle: bool, size: u8, at: &[(u8, f32, u8)], stops: &Stops) -> Self {
            let mask = at.iter().fold(0, |mask, &(bit, _, _)| mask | bit);
            let blob = self
                .u8(1)
                .u8(0)
                .f32(0.)
                .u8(u8::from(circle))
                .u8(size)
                .u8(mask);
            at.iter()
                .fold(blob, |blob, &(_, value, unit)| blob.f32(value).u8(unit))
                .stops(stops)
        }
        fn explicit(self, circle: bool, x: (f32, u8), y: (f32, u8), stops: &Stops) -> Self {
            self.u8(1)
                .u8(0)
                .f32(0.)
                .u8(u8::from(circle))
                .u8(4)
                .f32(x.0)
                .u8(x.1)
                .f32(y.0)
                .u8(y.1)
                .u8(0)
                .stops(stops)
        }
        fn stops(self, stops: &Stops) -> Self {
            stops
                .iter()
                .fold(self.u8(stops.len() as u8), |blob, &(color, position)| {
                    let blob = blob.u32(color.unwrap_or(0)).u8(u8::from(color.is_some()));
                    match position {
                        Some((value, unit)) => blob.u8(unit).f32(value),
                        None => blob.u8(0).f32(0.),
                    }
                })
        }
        fn effects(self) -> Effects {
            decode(&self.0).unwrap()
        }
    }

    fn spectrum() -> [Pair; 2] {
        [(Some(RED), None), (Some(BLUE), None)]
    }
    fn fade() -> [Pair; 2] {
        [(Some(0xffffffff), None), (Some(BLACK), None)]
    }
    fn pixel(surface: &mut Surface, x: i32, y: i32) -> (u8, u8, u8) {
        let c = surface.peek_pixels().unwrap().get_color((x, y));
        (c.r(), c.g(), c.b())
    }
    fn layer(blob: Blob, radius: f32) -> Surface {
        let effects = blob.effects();
        let mut surface = surfaces::raster_n32_premul((220, 120)).unwrap();
        let c = surface.canvas();
        c.clear(Color::WHITE);
        c.translate((60., 40.));
        let shape = RRect::new_rect_xy(Rect::from_wh(100., 40.), radius, radius);
        effects.draw_outer(c, shape);
        let mut paint = Paint::default();
        paint.set_anti_alias(true).set_color(color(u32::MAX));
        c.draw_rrect(shape, &paint);
        effects.draw_inner(c, shape);
        surface
    }
    fn red(c: (u8, u8, u8)) -> bool {
        c.0 > 240 && c.2 < 40
    }
    fn blue(c: (u8, u8, u8)) -> bool {
        c.2 > 240 && c.0 < 40
    }

    #[test]
    fn decode_rejects_corrupt_payloads() {
        let valid = Blob::default()
            .header(1, 1, 0.)
            .shadow(0., 0., 4., 0., RED)
            .linear(0, 90., &fade());
        let bytes = valid.0;
        assert_eq!(bytes.len(), 20 + 21 + 7 + 2 * 10);
        assert!(decode(&bytes).is_some());
        assert!(decode(&[]).is_none());
        for end in 0..bytes.len() {
            assert!(decode(&bytes[..end]).is_none());
        }
        for (at, value) in [
            (0, 2),
            (1, 33),
            (2, 17),
            (3, 1),
            (40, 2),
            (41, 7),
            (42, 5),
            (47, 0),
            (47, 65),
            (52, 2),
            (53, 3),
        ] {
            let mut corrupt = bytes.clone();
            corrupt[at] = value;
            assert!(decode(&corrupt).is_none(), "byte {at}");
        }
        let mut corrupt = bytes.clone();
        corrupt[28..32].copy_from_slice(&f32::NAN.to_le_bytes());
        assert!(decode(&corrupt).is_none());
        corrupt = bytes.clone();
        corrupt[64..68].copy_from_slice(&f32::INFINITY.to_le_bytes());
        assert!(decode(&corrupt).is_none());
        let mut trailing = bytes.clone();
        trailing.push(0);
        assert!(decode(&trailing).is_none());
        let radial = |blob: Blob| decode(&Blob::default().header(0, 1, 0.).bytes(&blob.0).0);
        assert!(radial(Blob::default().radial(true, 0, &[], &fade())).is_some());
        assert!(radial(Blob::default().radial(true, 5, &[], &fade())).is_none());
        assert!(radial(Blob::default().radial(false, 3, &[(16, 1., 2)], &fade())).is_none());
        assert!(radial(Blob::default().explicit(false, (-1., 1), (5., 1), &fade())).is_none());
        assert!(radial(Blob::default().explicit(false, (5., 3), (5., 1), &fade())).is_none());
        assert!(radial(Blob::default().radial(true, 0, &[(1, f32::NAN, 2)], &fade())).is_none());
        let decoded = decode(
            &Blob::default()
                .header(1, 3, 2.)
                .shadow(1., 2., 3., 4., RED)
                .linear(4, 0., &[(Some(RED), None)])
                .radial(true, 0, &[(1, 10., 2), (8, 5., 1)], &spectrum())
                .explicit(true, (30., 1), (50., 2), &fade())
                .0,
        )
        .unwrap();
        assert_eq!(
            (decoded.border, decoded.shadows.len(), decoded.layers.len()),
            ([2.; 4], 1, 3)
        );
        assert_eq!(
            decoded.shadows[0],
            Shadow {
                x: 1.,
                y: 2.,
                blur: 3.,
                spread: 4.,
                rgba: RED,
                inset: false,
            }
        );
        assert_eq!(
            decoded.layers[0].layer,
            Layer::Linear {
                direction: Direction::Corner(Corner::BottomLeft),
                stops: Box::new([Stop {
                    rgba: RED,
                    colored: true,
                    position: None,
                }]),
            }
        );
        assert!(matches!(
            &decoded.layers[1].layer,
            Layer::Radial {
                circle: true,
                size: Extent::Keyword(Keyword::ClosestSide),
                position,
                stops,
            } if stops.len() == 2
                && position.top == Some((10., Unit::Percent))
                && position.right == Some((5., Unit::Point))
                && position.left.is_none()
                && position.bottom.is_none()
        ));
        assert!(matches!(
            &decoded.layers[2].layer,
            Layer::Radial {
                circle: true,
                size: Extent::Explicit(x, y),
                ..
            } if *x == (30., Unit::Point) && *y == (50., Unit::Percent)
        ));
    }

    #[test]
    fn tile_payload_rejects_truncation_and_invalid_steps() {
        let mut data = Blob::default()
            .header(0, 1, 0.)
            .u8(2)
            .f32(-15.)
            .f32(40.)
            .f32(40.)
            .f32(0.)
            .f32(20.)
            .f32(0.)
            .u8(0)
            .f32(90.)
            .stops(&spectrum())
            .0;
        assert!(decode(&data).unwrap().layers[0].tile.is_some());
        for end in 0..data.len() {
            assert!(decode(&data[..end]).is_none());
        }
        for step in [-1., 1., f32::INFINITY, f32::NAN] {
            data[29..33].copy_from_slice(&step.to_le_bytes());
            assert!(decode(&data).is_none());
        }
    }
    #[test]
    fn damage_includes_the_transformed_shadow_not_the_inset() {
        let effects = Blob::default()
            .header(2, 0, 0.)
            .shadow(10., -8., 4., 2., RED)
            .inset(900., 400., 700., 300., BLUE)
            .effects();
        let local = Rect::from_wh(40., 20.);
        let transform = Matrix::scale((-2., 0.5));
        let mut bounds = transform.map_rect(local).0;
        effects.expand_bounds(&mut bounds, local, &transform);
        assert_eq!(bounds, Rect::new(-116., -17., 0., 19.));
    }
    #[test]
    fn outer_shadows_wrap_the_border_box_first_on_top() {
        let ring = Blob::default()
            .header(1, 0, 0.)
            .shadow(0., 0., 0., 4., GREEN);
        let mut s = layer(ring.clone(), 0.);
        assert_eq!(pixel(&mut s, 57, 60), (0, 255, 0));
        assert_eq!(pixel(&mut s, 162, 60), (0, 255, 0));
        assert_eq!(pixel(&mut s, 100, 82), (0, 255, 0));
        assert_eq!(pixel(&mut s, 100, 37), (0, 255, 0));
        assert_eq!(pixel(&mut s, 55, 60), WHITE);
        assert_eq!(pixel(&mut s, 164, 60), WHITE);
        assert_eq!(pixel(&mut s, 61, 60), WHITE);
        let mut round = layer(ring, 20.);
        assert_eq!(pixel(&mut round, 58, 38), WHITE);
        assert!(pixel(&mut round, 63, 43).1 > 240);
        let mut stacked = layer(
            Blob::default()
                .header(2, 0, 0.)
                .shadow(0., 0., 0., 4., BLUE)
                .shadow(0., 0., 0., 8., RED),
            0.,
        );
        assert_eq!(pixel(&mut stacked, 57, 60), (0, 0, 255));
        assert_eq!(pixel(&mut stacked, 54, 60), (255, 0, 0));
        assert_eq!(pixel(&mut stacked, 51, 60), WHITE);
        let mut moved = layer(
            Blob::default().header(1, 0, 0.).shadow(6., 6., 0., 0., RED),
            0.,
        );
        assert_eq!(pixel(&mut moved, 162, 60), (255, 0, 0));
        assert_eq!(pixel(&mut moved, 70, 84), (255, 0, 0));
        assert_eq!(pixel(&mut moved, 62, 84), WHITE);
        assert_eq!(pixel(&mut moved, 58, 50), WHITE);
        let mut soft = layer(
            Blob::default()
                .header(1, 0, 0.)
                .shadow(0., 0., 10., 0., RED),
            0.,
        );
        let (near, mid, far) = (
            pixel(&mut soft, 59, 60),
            pixel(&mut soft, 57, 60),
            pixel(&mut soft, 39, 60),
        );
        assert_eq!(far, WHITE);
        assert!(
            near.0 == 255 && near.1 == near.2 && near.1 < 190 && mid.1 > near.1 + 20 && mid.1 < 250
        );
    }
    #[test]
    fn inset_shadows_stay_inside_the_padding_box() {
        let mut ring = layer(
            Blob::default().header(1, 0, 4.).inset(0., 0., 0., 4., RED),
            0.,
        );
        assert_eq!(pixel(&mut ring, 61, 60), WHITE);
        assert_eq!(pixel(&mut ring, 65, 60), (255, 0, 0));
        assert_eq!(pixel(&mut ring, 70, 60), WHITE);
        let mut soft = layer(
            Blob::default()
                .header(1, 0, 0.)
                .inset(0., 0., 8., 0., BLACK),
            0.,
        );
        assert_eq!(pixel(&mut soft, 110, 60), WHITE);
        let edge = pixel(&mut soft, 60, 60);
        assert!(edge.0 < 200 && edge.0 == edge.1 && edge.0 == edge.2);
        let mut solid = layer(
            Blob::default()
                .header(1, 0, 0.)
                .inset(4., 0., 0., 30., GREEN),
            0.,
        );
        assert_eq!(pixel(&mut solid, 110, 60), (0, 255, 0));
        assert_eq!(pixel(&mut solid, 59, 60), WHITE);
        let mut hidden = layer(
            Blob::default()
                .header(1, 0, 0.)
                .inset(0., 0., 0., -30., GREEN),
            0.,
        );
        assert_eq!(pixel(&mut hidden, 61, 60), WHITE);
    }
    #[test]
    fn linear_gradients_follow_angles_and_corner_keywords() {
        let stops = spectrum();
        let mut right = layer(Blob::default().header(0, 1, 0.).linear(0, 90., &stops), 0.);
        assert!(red(pixel(&mut right, 61, 60)) && blue(pixel(&mut right, 158, 60)));
        let middle = pixel(&mut right, 110, 60);
        assert!(
            (i32::from(middle.0) - 128).abs() < 12
                && (i32::from(middle.2) - 128).abs() < 12
                && middle.1 == 0
        );
        let mut down = layer(Blob::default().header(0, 1, 0.).linear(0, 180., &stops), 0.);
        assert!(red(pixel(&mut down, 110, 41)) && blue(pixel(&mut down, 110, 78)));
        let mut diagonal = layer(Blob::default().header(0, 1, 0.).linear(0, 45., &stops), 0.);
        assert!(red(pixel(&mut diagonal, 62, 79)) && blue(pixel(&mut diagonal, 155, 41)));
        let mut corner = layer(Blob::default().header(0, 1, 0.).linear(2, 0., &stops), 0.);
        assert!(red(pixel(&mut corner, 61, 41)) && blue(pixel(&mut corner, 158, 79)));
        let mut round = layer(Blob::default().header(0, 1, 0.).linear(0, 90., &stops), 20.);
        assert_eq!(pixel(&mut round, 60, 40), WHITE);
        assert!(red(pixel(&mut round, 61, 60)));
    }
    #[test]
    fn radial_gradients_use_the_ending_shape_and_grow_past_it() {
        let mut closest = layer(
            Blob::default()
                .header(0, 1, 0.)
                .radial(true, 0, &[], &fade()),
            0.,
        );
        assert!(pixel(&mut closest, 110, 60).0 > 240);
        assert!(pixel(&mut closest, 110, 41).0 < 40);
        assert_eq!(pixel(&mut closest, 61, 41), (0, 0, 0));
        let sample = 255. * (1. - 10.5_f32.hypot(0.5) / 20.);
        assert!((f32::from(pixel(&mut closest, 120, 60).0) - sample).abs() < 2.);
        let mut far = layer(
            Blob::default()
                .header(0, 1, 0.)
                .radial(false, 3, &[], &spectrum()),
            0.,
        );
        assert!(blue(pixel(&mut far, 61, 41)));
        let edge = pixel(&mut far, 110, 79);
        assert!((60..100).contains(&edge.0) && (155..200).contains(&edge.2));
        let mut fixed = layer(
            Blob::default()
                .header(0, 1, 0.)
                .explicit(true, (30., 1), (30., 1), &spectrum()),
            0.,
        );
        assert!(red(pixel(&mut fixed, 110, 60)) && blue(pixel(&mut fixed, 139, 60)));
        let mut at = layer(
            Blob::default()
                .header(0, 1, 0.)
                .radial(true, 0, &[(1, 50., 2), (4, 25., 2)], &fade()),
            0.,
        );
        assert!(pixel(&mut at, 85, 60).0 > 240);
        assert_eq!(pixel(&mut at, 134, 60), (0, 0, 0));
        let mut beyond = layer(
            Blob::default().header(0, 1, 0.).radial(
                true,
                0,
                &[],
                &[
                    (Some(0xffffffff), Some((0., 2))),
                    (Some(BLACK), Some((200., 2))),
                ],
            ),
            0.,
        );
        assert!((i32::from(pixel(&mut beyond, 110, 41).0) - 137).abs() < 14);
        let mut flat = layer(
            Blob::default()
                .header(0, 1, 0.)
                .explicit(false, (0., 1), (0., 1), &spectrum()),
            0.,
        );
        assert!(blue(pixel(&mut flat, 110, 60)));
    }
    #[test]
    fn color_stops_follow_the_css_fixup_rules() {
        let spread = [(Some(RED), None), (Some(GREEN), None), (Some(BLUE), None)];
        let m = pixel(
            &mut layer(Blob::default().header(0, 1, 0.).linear(0, 90., &spread), 0.),
            110,
            60,
        );
        assert!(m.1 > 240 && m.0 < 20 && m.2 < 20);
        let hinted = [
            (Some(RED), None),
            (None, Some((20., 2))),
            (Some(BLUE), None),
        ];
        let mut hinted = layer(Blob::default().header(0, 1, 0.).linear(0, 90., &hinted), 0.);
        for x in [70, 80, 110] {
            let h = pixel(&mut hinted, x, 60);
            let t = (x as f32 + 0.5 - 60.) / 100.;
            let blue = 255. * t.powf(-LN_2 / 0.2_f32.ln());
            assert!((f32::from(h.2) - blue).abs() < 3. && h.1 == 0 && h.0.abs_diff(255 - h.2) < 2);
        }
        let hard = [(Some(RED), Some((50., 2))), (Some(BLUE), Some((50., 2)))];
        let mut s = layer(Blob::default().header(0, 1, 0.).linear(0, 90., &hard), 0.);
        assert!(red(pixel(&mut s, 109, 60)) && blue(pixel(&mut s, 110, 60)));
        let over = [(Some(RED), Some((0., 2))), (Some(BLUE), Some((200., 2)))];
        let p = pixel(
            &mut layer(Blob::default().header(0, 1, 0.).linear(0, 90., &over), 0.),
            158,
            60,
        );
        assert!((110..150).contains(&p.0) && (110..150).contains(&p.2) && p.1 == 0);
        let under = [(Some(RED), Some((-50., 2))), (Some(BLUE), Some((50., 2)))];
        let mut s = layer(Blob::default().header(0, 1, 0.).linear(0, 90., &under), 0.);
        let p = pixel(&mut s, 61, 60);
        assert!((110..150).contains(&p.0) && (110..150).contains(&p.2));
        assert!(blue(pixel(&mut s, 110, 60)));
        let alpha = [(Some(0xff000080), None), (Some(BLUE), None)];
        let p = pixel(
            &mut layer(Blob::default().header(0, 1, 0.).linear(0, 90., &alpha), 0.),
            61,
            60,
        );
        assert!(
            (240..=255).contains(&p.0) && (118..=138).contains(&p.1) && (118..=138).contains(&p.2)
        );
    }
    #[test]
    fn gradients_use_the_padding_box_and_stack_first_on_top() {
        let stops = spectrum();
        let mut s = layer(Blob::default().header(0, 1, 10.).linear(0, 90., &stops), 0.);
        assert_eq!(pixel(&mut s, 65, 60), WHITE);
        assert_eq!(pixel(&mut s, 155, 60), WHITE);
        assert!(red(pixel(&mut s, 71, 60)) && blue(pixel(&mut s, 148, 60)));
        let glow = [(Some(0xff000080), None), (Some(0xff000080), None)];
        let base = [(Some(BLUE), None), (Some(BLUE), None)];
        let mut stacked = layer(
            Blob::default()
                .header(0, 2, 0.)
                .linear(0, 90., &glow)
                .linear(0, 90., &base),
            0.,
        );
        let m = pixel(&mut stacked, 110, 60);
        assert!((i32::from(m.0) - 128).abs() < 4 && (i32::from(m.2) - 128).abs() < 4 && m.1 == 0);
    }
}
