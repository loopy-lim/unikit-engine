use super::{Input, Scene, navigation::Wheel};
use std::time::{Duration, Instant};

struct Target {
    input: Input,
    moved: bool,
}

pub(crate) struct Pan {
    chain: Vec<Target>,
    active: usize,
    horizontal: bool,
    refresh: Option<Input>,
    pointer: (f32, f32),
    last: Instant,
    velocity: f32,
}

impl Pan {
    #[cfg(feature = "runtime")]
    pub(crate) fn active(&self) -> i32 {
        self.chain[self.active].input.tag
    }
    #[cfg(feature = "runtime")]
    pub(crate) fn replaced_by(&self, cmd: super::ScrollCommand) -> bool {
        self.chain.iter().any(|target| cmd.replaces(target.input))
    }
}

const PULL_DISTANCE: f32 = 72.;

impl Scene {
    pub(super) fn refresh_control(&self, tag: i32) -> Option<i32> {
        let scroll = self.nodes.get(&tag)?;
        if scroll.data.kind != 5 || scroll.data.horizontal != 0 {
            return None;
        }
        scroll
            .children
            .iter()
            .copied()
            .find(|child| self.nodes[child].data.kind == 14)
    }
    #[cfg(feature = "runtime")]
    pub(crate) fn set_refreshing(
        &mut self,
        epoch: u64,
        generation: u64,
        tag: i32,
        refreshing: bool,
    ) -> bool {
        if self.epoch == epoch
            && let Some(node) = self.nodes.get_mut(&tag)
            && node.data.generation == generation
            && node.data.kind == 14
        {
            return std::mem::replace(&mut node.refreshing, refreshing) != refreshing;
        }
        false
    }
    #[cfg(feature = "runtime")]
    pub(super) fn draw_refresh(&self, tag: i32, c: &super::Canvas) {
        use super::{Color, Paint, Rect, color};
        let Some(refresh) = self.refresh_control(tag) else {
            return;
        };
        let n = &self.nodes[&tag];
        let control = self.nodes[&refresh].data;
        let busy = self.nodes[&refresh].refreshing;
        if !busy && (n.pull == 0. || n.scroll != 0.) {
            return;
        }
        let progress = if busy {
            1.
        } else {
            (n.pull / PULL_DISTANCE).min(1.)
        };
        let x = n.data.layout.w * 0.5;
        let y = control.style.content_y + progress * 40. - 10.;
        let mut paint = Paint::default();
        paint.set_anti_alias(true).set_color(Color::WHITE);
        c.draw_circle((x, y), 16., &paint);
        paint
            .set_color(color(control.indicator_rgba))
            .set_stroke(true)
            .set_stroke_width(3.);
        static START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
        let angle = if busy {
            START.get_or_init(Instant::now).elapsed().as_secs_f32() * 360.
        } else {
            -90.
        };
        c.draw_arc(
            Rect::from_xywh(x - 10., y - 10., 20., 20.),
            angle,
            300. * progress,
            false,
            &paint,
        );
    }
    fn pan_axis(&self, tag: i32) -> Option<bool> {
        let d = &self.nodes.get(&tag)?.data;
        (d.kind == 5 && d.scroll_disabled == 0 && d.pointer_events != 2 && self.pointer_path(tag))
            .then_some(d.horizontal != 0)
    }
    pub(crate) fn reconcile_pan(&mut self, pan: &mut Pan) -> bool {
        let first = pan.chain[0].input;
        if pan.refresh.is_some() && self.current(first) && self.nodes[&first.tag].scroll > 0. {
            pan.refresh = None;
            self.reset_pull(pan);
        }
        self.pan_valid(pan)
    }
    fn pan_valid(&self, pan: &Pan) -> bool {
        let mut ancestor = Some(pan.chain[0].input.tag);
        if let Some(control) = pan.refresh
            && (!self.current(control)
                || self.refresh_control(pan.chain[0].input.tag) != Some(control.tag)
                || self.nodes[&control.tag].refreshing)
        {
            return false;
        }
        for target in &pan.chain {
            let tag = target.input.tag;
            if !self.current(target.input) || self.pan_axis(tag) != Some(pan.horizontal) {
                return false;
            }
            while ancestor != Some(tag) {
                let Some(current) = ancestor else {
                    return false;
                };
                ancestor = self.nodes[&current].parent;
            }
        }
        true
    }
    pub(crate) fn begin_pan(&self, x: f32, y: f32, now: Instant) -> Option<Pan> {
        let mut tag = self.hit(x, y)?;
        let mut chain = Vec::new();
        let mut axis = None;
        while tag != 1 {
            if let Some(horizontal) = self.pan_axis(tag)
                && (self.scroll_limit(tag) > 0. || self.refresh_control(tag).is_some())
                && *axis.get_or_insert(horizontal) == horizontal
            {
                chain.push(Target {
                    input: self.input(tag, x, y)?,
                    moved: false,
                });
            }
            tag = self.nodes[&tag].parent?;
        }
        let horizontal = axis?;
        let first = chain[0].input.tag;
        let refresh = self
            .refresh_control(first)
            .filter(|id| self.nodes[&first].scroll == 0. && !self.nodes[id].refreshing)
            .and_then(|id| self.input(id, x, y));
        Some(Pan {
            chain,
            active: 0,
            horizontal,
            refresh,
            pointer: (x, y),
            last: now,
            velocity: 0.,
        })
    }
    pub(crate) fn move_pan(&mut self, pan: &mut Pan, x: f32, y: f32, now: Instant) -> Option<()> {
        if !self.reconcile_pan(pan) {
            return None;
        }
        let elapsed = now.saturating_duration_since(pan.last).as_secs_f32();
        let mut remaining = 1.;
        let mut velocity = 0.;
        for (index, target) in pan.chain.iter_mut().enumerate() {
            let tag = target.input.tag;
            let start = self.input(tag, pan.pointer.0, pan.pointer.1)?;
            let end = self.input(tag, x, y)?;
            let delta = if pan.horizontal {
                start.local_x - end.local_x
            } else {
                start.local_y - end.local_y
            };
            if !delta.is_finite() {
                return None;
            }
            if delta == 0. {
                continue;
            }
            let limit = self.scroll_limit(tag);
            let n = self.nodes.get_mut(&tag)?;
            if index == 0 && pan.refresh.is_some() && n.scroll == 0. {
                n.wheel = None;
                let excess = delta - n.pull;
                n.pull = (-excess).clamp(0., PULL_DISTANCE * 2.);
                if excess <= 0. {
                    break;
                }
                remaining = excess as f64 / delta as f64;
            }
            let next = (n.scroll as f64 + delta as f64 * remaining).clamp(0., limit as f64) as f32;
            let used = next - n.scroll;
            if used == 0. {
                continue;
            }
            let speed = (used / elapsed.max(0.008)).clamp(-3600., 3600.);
            velocity = if elapsed > 0.12 {
                0.
            } else if index == pan.active && speed * pan.velocity > 0. {
                speed * 0.65 + pan.velocity * 0.35
            } else {
                speed
            };
            pan.active = index;
            #[cfg(feature = "runtime")]
            if !target.moved {
                if std::mem::take(&mut n.wheel_drag) {
                    n.scroll_events.push(super::navigation::ScrollPhase::End {
                        offset: n.scroll,
                        velocity: 0.,
                        target: n.scroll,
                    });
                }
                n.scroll_events
                    .push(super::navigation::ScrollPhase::Begin(n.scroll));
            }
            pan.refresh = None;
            target.moved = true;
            n.pending_offset = None;
            n.wheel = None;
            n.scroll = next;
            remaining -= used as f64 / delta as f64;
            if remaining < 0.00001 {
                break;
            }
        }
        pan.velocity = velocity;
        pan.last = now;
        pan.pointer = (x, y);
        Some(())
    }
    #[cfg(feature = "runtime")]
    pub(crate) fn interrupt_pan(&mut self, pan: Pan) {
        self.reset_pull(&pan);
        for target in pan.chain {
            if target.moved
                && self.current(target.input)
                && let Some(n) = self.nodes.get_mut(&target.input.tag)
            {
                n.scroll_events.push(super::navigation::ScrollPhase::End {
                    offset: n.scroll,
                    velocity: 0.,
                    target: n.scroll,
                });
            }
        }
    }
    fn reset_pull(&mut self, pan: &Pan) {
        let scroll = pan.chain[0].input;
        if self.epoch == scroll.epoch
            && let Some(node) = self.nodes.get_mut(&scroll.tag)
            && node.data.generation == scroll.generation
        {
            node.pull = 0.;
        }
    }
    #[cfg(feature = "runtime")]
    pub(crate) fn release_pan(&mut self, pan: Pan, now: Instant) -> Result<(), &'static str> {
        let refresh = pan.refresh.filter(|_| {
            self.pan_valid(&pan)
                && self.nodes[&pan.chain[0].input.tag].scroll == 0.
                && self.nodes[&pan.chain[0].input.tag].pull >= PULL_DISTANCE
        });
        self.end_pan(pan, now);
        if let Some(control) = refresh {
            control.component(10, 0, &[])?;
            self.set_refreshing(control.epoch, control.generation, control.tag, true);
        }
        Ok(())
    }
    pub(crate) fn cancel_pan(&mut self, mut pan: Pan) {
        pan.velocity = 0.;
        self.end_pan(pan, Instant::now());
    }
    pub(crate) fn end_pan(&mut self, pan: Pan, now: Instant) {
        self.reset_pull(&pan);
        if !self.pan_valid(&pan) {
            return;
        }
        for (index, target) in pan.chain.iter().enumerate() {
            if !target.moved {
                continue;
            }
            let tag = target.input.tag;
            let limit = self.scroll_limit(tag);
            let n = self.nodes.get_mut(&tag).unwrap();
            let fling = index == pan.active
                && now.saturating_duration_since(pan.last) < Duration::from_millis(100)
                && pan.velocity.abs() >= 80.;
            let projected = if fling {
                (n.scroll + pan.velocity * 0.12).clamp(0., limit)
            } else {
                n.scroll
            };
            let target = match n.snap_grid() {
                Some(grid)
                    if fling
                        && (n.data.snap_mode == 4
                            || (n.data.disable_interval_momentum != 0
                                && matches!(n.data.snap_mode, 1..=3))) =>
                {
                    grid.next(n.scroll, pan.velocity, limit)
                }
                Some(grid) => grid.nearest(projected, limit),
                None => projected,
            };
            #[cfg(feature = "runtime")]
            n.scroll_events.push(super::navigation::ScrollPhase::End {
                offset: n.scroll,
                velocity: if fling { pan.velocity / 1000. } else { 0. },
                target,
            });
            if target != n.scroll {
                n.wheel = Some(Wheel::coast(n.scroll, target, fling));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::{Layout, Mutation, Node};

    fn refresh_scene(inner_content: f32) -> Scene {
        let mut s = Scene::new(1);
        for (tag, parent, kind, y, h) in [
            (2, 1, 5, 0., 100.),
            (3, 2, 1, 0., 300.),
            (4, 3, 5, 0., 60.),
            (5, 4, 1, 0., inner_content),
            (7, 4, 14, 0., 0.),
        ] {
            let data = Mutation {
                tag,
                kind,
                opacity: 1.,
                affine: [1., 0., 0., 1., 0., 0.],
                layout: Layout {
                    y,
                    w: 100.,
                    h,
                    ..Default::default()
                },
                ..Default::default()
            };
            s.nodes.insert(
                tag,
                Node {
                    data,
                    parent: Some(parent),
                    ..Default::default()
                },
            );
            s.nodes.get_mut(&parent).unwrap().children.push(tag);
        }
        s
    }
    fn collapse(s: &mut Scene, start: Instant) -> Pan {
        let mut pan = s.begin_pan(10., 30., start).unwrap();
        assert!(pan.refresh.is_some());
        s.move_pan(&mut pan, 10., 80., start).unwrap();
        assert_eq!((s.nodes[&4].pull, s.nodes[&2].scroll), (50., 0.));
        s.move_pan(&mut pan, 10., 0., start + Duration::from_millis(16))
            .unwrap();
        pan
    }
    #[test]
    fn collapsed_pull_hands_only_its_remainder_to_outer_scrollers() {
        let start = Instant::now();
        let mut s = refresh_scene(50.);
        let pan = collapse(&mut s, start);
        assert_eq!(
            (s.nodes[&4].pull, s.nodes[&4].scroll, s.nodes[&2].scroll),
            (0., 0., 30.)
        );
        assert!(pan.refresh.is_none());
        let mut s = refresh_scene(80.);
        collapse(&mut s, start);
        assert_eq!((s.nodes[&4].scroll, s.nodes[&2].scroll), (20., 10.));
        let mut s = refresh_scene(80.);
        s.nodes.get_mut(&2).unwrap().data.scroll_disabled = 1;
        collapse(&mut s, start);
        assert_eq!((s.nodes[&4].scroll, s.nodes[&2].scroll), (20., 0.));
    }
    #[test]
    fn converted_drag_outlives_its_refresh_control() {
        let start = Instant::now();
        for (height, inner) in [(50., 0.), (80., 20.)] {
            let mut s = refresh_scene(height);
            let mut pan = collapse(&mut s, start);
            assert_eq!(
                (s.nodes[&4].scroll, s.nodes[&2].scroll),
                (inner, 30. - inner)
            );
            s.nodes
                .get_mut(&4)
                .unwrap()
                .children
                .retain(|&child| child != 7);
            assert!(s.nodes.remove(&7).is_some());
            assert!(s.pan_valid(&pan));
            s.move_pan(&mut pan, 10., -20., start + Duration::from_millis(32))
                .unwrap();
            assert_eq!(
                (s.nodes[&4].scroll, s.nodes[&2].scroll),
                (inner, 50. - inner)
            );
            s.end_pan(pan, start + Duration::from_secs(1));
            assert!(s.nodes[&2].wheel.is_none());
        }
    }
    #[test]
    fn unfinished_pull_still_follows_its_refresh_control() {
        let start = Instant::now();
        let mut s = refresh_scene(50.);
        let mut pan = s.begin_pan(10., 30., start).unwrap();
        s.move_pan(&mut pan, 10., 80., start).unwrap();
        assert_eq!(s.nodes[&4].pull, 50.);
        s.nodes.get_mut(&7).unwrap().refreshing = true;
        assert!(!s.pan_valid(&pan));
        s.nodes.get_mut(&7).unwrap().refreshing = false;
        assert!(s.pan_valid(&pan));
        s.nodes
            .get_mut(&4)
            .unwrap()
            .children
            .retain(|&child| child != 7);
        s.nodes.remove(&7);
        assert!(s.move_pan(&mut pan, 10., 130., start).is_none());
    }
    #[test]
    fn scroller_leaving_the_top_retires_a_stale_pull() {
        let start = Instant::now();
        let mut s = refresh_scene(80.);
        let mut pan = s.begin_pan(10., 30., start).unwrap();
        s.move_pan(&mut pan, 10., 110., start).unwrap();
        assert_eq!(s.nodes[&4].pull, 80.);
        s.nodes.get_mut(&4).unwrap().scroll = 10.;
        s.move_pan(&mut pan, 10., 120., start + Duration::from_millis(16))
            .unwrap();
        assert_eq!((s.nodes[&4].pull, s.nodes[&4].scroll), (0., 0.));
        assert!(pan.refresh.is_none());
        s.move_pan(&mut pan, 10., 150., start + Duration::from_millis(32))
            .unwrap();
        assert_eq!(
            (s.nodes[&4].pull, s.nodes[&4].scroll, s.nodes[&2].scroll),
            (0., 0., 0.)
        );
    }
    #[test]
    fn external_scroll_retires_pull_before_removal_or_return_to_top() {
        let start = Instant::now();
        let mut s = refresh_scene(80.);
        let mut pan = s.begin_pan(10., 30., start).unwrap();
        s.move_pan(&mut pan, 10., 110., start).unwrap();
        s.nodes.get_mut(&4).unwrap().scroll = 10.;
        s.nodes
            .get_mut(&4)
            .unwrap()
            .children
            .retain(|&tag| tag != 7);
        s.nodes.remove(&7);
        assert!(s.reconcile_pan(&mut pan));
        assert_eq!(s.nodes[&4].pull, 0.);
        s.nodes.get_mut(&4).unwrap().scroll = 0.;
        s.move_pan(&mut pan, 10., 80., start).unwrap();
        assert_eq!((s.nodes[&4].scroll, s.nodes[&2].scroll), (20., 10.));
    }
    #[test]
    fn wheel_completing_under_a_new_grab_starts_a_drag_instead_of_a_pull() {
        let start = Instant::now();
        let mut s = refresh_scene(80.);
        s.nodes.get_mut(&4).unwrap().wheel = Some(Wheel::new(0., 20.));
        let mut pan = s.begin_pan(10., 30., start).unwrap();
        assert!(pan.refresh.is_some());
        assert!(!s.advance_wheel(start + Duration::from_secs(1)));
        s.move_pan(&mut pan, 10., 80., start).unwrap();
        assert_eq!((s.nodes[&4].pull, s.nodes[&4].scroll), (0., 0.));
        assert!(pan.refresh.is_none());
        s.move_pan(&mut pan, 10., 50., start + Duration::from_millis(16))
            .unwrap();
        assert_eq!((s.nodes[&4].scroll, s.nodes[&2].scroll), (20., 10.));
    }
}
