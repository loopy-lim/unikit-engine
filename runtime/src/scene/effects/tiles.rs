use super::{Layer, Reader, layer_paint};
use skia_safe::{Canvas, FilterMode, Matrix, Paint, PictureRecorder, Rect, TileMode};

#[derive(Debug, PartialEq)]
struct Axis {
    start: f32,
    length: f32,
    step: f32,
}
impl Axis {
    fn read(r: &mut Reader<'_>) -> Option<Self> {
        let start = r.range(-super::MAX_POSITION, super::MAX_POSITION)?;
        let length = r.range(0., super::MAX_EXTENT)?;
        let step = r.range(0., super::MAX_POSITION)?;
        (step == 0. || step >= length).then_some(Self {
            start,
            length,
            step,
        })
    }
    fn mode(&self) -> TileMode {
        if self.step == 0. {
            TileMode::Decal
        } else {
            TileMode::Repeat
        }
    }
}

#[derive(Debug, PartialEq)]
pub(super) struct Tile {
    x: Axis,
    y: Axis,
}
impl Tile {
    pub(super) fn read(r: &mut Reader<'_>) -> Option<Self> {
        Some(Self {
            x: Axis::read(r)?,
            y: Axis::read(r)?,
        })
    }
    pub(super) fn draw(&self, canvas: &Canvas, layer: &Layer, area: Rect) {
        let (x, y) = (&self.x, &self.y);
        let origin = (area.left + x.start, area.top + y.start);
        let tile = Rect::from_wh(x.length, y.length);
        if tile.is_empty() {
            return;
        }
        if x.step == 0. && y.step == 0. {
            let rect = Rect::from_xywh(origin.0, origin.1, x.length, y.length);
            if let Some(paint) = layer_paint(layer, &rect) {
                let mut visible = rect;
                if visible.intersect(area) {
                    canvas.draw_rect(visible, &paint);
                }
            }
            return;
        }
        let Some(paint) = layer_paint(layer, &tile) else {
            return;
        };
        let cycle = Rect::from_wh(x.step.max(x.length), y.step.max(y.length));
        let mut recorder = PictureRecorder::new();
        recorder
            .begin_recording(cycle, false)
            .draw_rect(tile, &paint);
        if let Some(picture) = recorder.finish_recording_as_picture(None) {
            let shader = picture.to_shader(
                (x.mode(), y.mode()),
                FilterMode::Nearest,
                Some(&Matrix::translate(origin)),
                Some(&cycle),
            );
            canvas.draw_rect(area, Paint::default().set_shader(shader));
        }
    }
}
