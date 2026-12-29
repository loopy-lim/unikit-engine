#[cfg(test)]
mod tests;

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

const SCROLL_DURATION: Duration = Duration::from_millis(240);

const DRAG_THRESHOLD: f32 = 6.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Viewport {
    pub tag: i32,
    pub parent: Option<i32>,
    pub content: [f32; 2],
    pub size: [f32; 2],
    pub initial: [f32; 2],
    pub enabled: bool,
}

impl Viewport {
    fn max_offset(&self) -> [f32; 2] {
        [
            max_axis(self.content[0], self.size[0]),
            max_axis(self.content[1], self.size[1]),
        ]
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Entry {
    view: Viewport,
    offset: [f32; 2],
    motion: Option<Motion>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Motion {
    start: Instant,
    from: [f32; 2],
    to: [f32; 2],
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ScrollState {
    entries: HashMap<i32, Entry>,
}

impl ScrollState {
    pub fn sync(&mut self, views: &[Viewport]) {
        let mut next = HashMap::with_capacity(views.len());
        for &view in views {
            let max = view.max_offset();
            let base = self
                .entries
                .get(&view.tag)
                .map_or(view.initial, |entry| entry.offset);
            let offset = [
                clamp_axis(base[0], max[0], 0.0),
                clamp_axis(base[1], max[1], 0.0),
            ];
            let motion = self
                .entries
                .get(&view.tag)
                .filter(|entry| entry.view.max_offset() == max)
                .and_then(|entry| entry.motion);
            next.insert(
                view.tag,
                Entry {
                    view,
                    offset,
                    motion,
                },
            );
        }
        self.entries = next;
    }

    pub fn animate(&mut self, tag: i32, offset: Option<[f32; 2]>, start: Instant) {
        let Some(entry) = self.entries.get_mut(&tag) else {
            return;
        };
        let max = entry.view.max_offset();
        let from = entry.offset;
        let to = offset.map_or(max, |target| {
            [0, 1].map(|i| clamp_axis(target[i], max[i], from[i]))
        });
        entry.motion = (from != to).then_some(Motion { start, from, to });
    }

    pub fn animating(&self) -> bool {
        self.entries.values().any(|e| e.motion.is_some())
    }

    pub fn advance(&mut self, now: Instant) -> bool {
        let mut changed = false;
        for entry in self.entries.values_mut() {
            let Some(m) = entry.motion else { continue };
            let elapsed = now.saturating_duration_since(m.start);
            let next = if elapsed >= SCROLL_DURATION {
                entry.motion = None;
                m.to
            } else {
                let remaining = (1. - elapsed.div_duration_f32(SCROLL_DURATION)).powi(3);
                [0, 1].map(|i| m.to[i] + (m.from[i] - m.to[i]) * remaining)
            };
            changed |= next != entry.offset;
            entry.offset = next;
        }
        changed
    }

    pub fn offset(&self, tag: i32) -> [f32; 2] {
        self.entries
            .get(&tag)
            .map_or([0.0, 0.0], |entry| entry.offset)
    }

    pub fn wheel(&mut self, tag: i32, delta: [f32; 2]) -> bool {
        let mut remaining = [finite_or_zero(delta[0]), finite_or_zero(delta[1])];
        if remaining == [0.0, 0.0] {
            return false;
        }
        let mut visited = HashSet::new();
        let mut current = Some(tag);
        let mut changed = false;
        while let Some(id) = current {
            if !visited.insert(id) {
                break;
            }
            let Some(entry) = self.entries.get_mut(&id) else {
                break;
            };
            let parent = entry.view.parent;
            if entry.view.enabled {
                entry.motion = None;
                let max = entry.view.max_offset();
                for axis in 0..2 {
                    let d = remaining[axis];
                    if d == 0.0 {
                        continue;
                    }
                    let prev = entry.offset[axis];
                    let target = prev + d;
                    let next = clamp_axis(target, max[axis], prev);
                    if next != prev {
                        entry.offset[axis] = next;
                        changed = true;
                    }
                    remaining[axis] = if d > 0.0 {
                        if target <= max[axis] {
                            0.0
                        } else {
                            (d - (next - prev)).max(0.0)
                        }
                    } else if target >= 0.0 {
                        0.0
                    } else {
                        (d - (next - prev)).min(0.0)
                    };
                }
                if remaining == [0.0, 0.0] {
                    break;
                }
            }
            current = parent;
        }
        changed
    }

    pub fn scroll_to(&mut self, tag: i32, offset: [f32; 2]) -> bool {
        let Some(entry) = self.entries.get_mut(&tag) else {
            return false;
        };
        entry.motion = None;
        let max = entry.view.max_offset();
        let next = [
            clamp_axis(offset[0], max[0], entry.offset[0]),
            clamp_axis(offset[1], max[1], entry.offset[1]),
        ];
        if next == entry.offset {
            return false;
        }
        entry.offset = next;
        true
    }

    pub fn scroll_to_end(&mut self, tag: i32) -> bool {
        let Some(entry) = self.entries.get_mut(&tag) else {
            return false;
        };
        entry.motion = None;
        let max = entry.view.max_offset();
        if max == entry.offset {
            return false;
        }
        entry.offset = max;
        true
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Press {
    active: Option<(i32, [f32; 2])>,
}

impl Press {
    pub fn down(&mut self, target: Option<i32>, point: [f32; 2]) {
        self.active = target
            .filter(|_| point[0].is_finite() && point[1].is_finite())
            .map(|tag| (tag, point));
    }

    pub fn moved(&mut self, point: [f32; 2]) {
        if let Some((_, start)) = self.active {
            let distance = (point[0] - start[0]).hypot(point[1] - start[1]);
            if !distance.is_finite() || distance > DRAG_THRESHOLD {
                self.active = None;
            }
        }
    }

    pub fn cancel(&mut self) {
        self.active = None;
    }

    pub fn up(&mut self, target: Option<i32>) -> Option<i32> {
        let (pressed, _) = self.active.take()?;
        (target == Some(pressed)).then_some(pressed)
    }
}

fn finite_or_zero(value: f32) -> f32 {
    if value.is_finite() { value } else { 0.0 }
}

fn max_axis(content: f32, size: f32) -> f32 {
    let max = (finite_or_zero(content).max(0.0) - finite_or_zero(size).max(0.0)).max(0.0);
    if max == 0.0 { 0.0 } else { max }
}

fn clamp_axis(value: f32, max: f32, fallback: f32) -> f32 {
    let clamped = if value.is_nan() { fallback } else { value }.clamp(0.0, max);
    if clamped == 0.0 { 0.0 } else { clamped }
}
