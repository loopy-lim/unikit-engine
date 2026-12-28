use super::Scene;
use std::{
    cell::OnceCell,
    collections::HashMap,
    time::{Duration, Instant},
};

#[cfg(feature = "runtime")]
#[derive(Clone, Copy)]
pub(super) enum ScrollPhase {
    Begin(f32),
    AnimationEnd(f32),
    End {
        offset: f32,
        velocity: f32,
        target: f32,
    },
}
#[derive(Clone, Copy, PartialEq)]
enum Motion {
    Input,
    Command,
    #[cfg(any(feature = "runtime", test))]
    Coast,
    Settle,
}
#[derive(Clone, Copy)]
pub(super) struct Wheel {
    start: Instant,
    from: f32,
    snap_direction: Option<f32>,
    motion: Motion,
    duration: Duration,
    pub(super) target: f32,
}
impl Wheel {
    pub(super) fn new(from: f32, target: f32) -> Self {
        Self {
            start: Instant::now(),
            snap_direction: None,
            motion: Motion::Input,
            duration: Duration::from_millis(110),
            from,
            target,
        }
    }
    fn command(from: f32, target: f32) -> Self {
        Self {
            motion: Motion::Command,
            ..Self::new(from, target)
        }
    }
    #[cfg(any(feature = "runtime", test))]
    pub(super) fn coast(from: f32, target: f32, fling: bool) -> Self {
        Self {
            duration: Duration::from_millis(if fling { 360 } else { 110 }),
            motion: Motion::Coast,
            snap_direction: Some(0.),
            ..Self::new(from, target)
        }
    }
    pub(super) fn pulse(from: f32, target: f32, delta: f32) -> Self {
        Self {
            snap_direction: Some(delta.signum()),
            ..Self::new(from, target)
        }
    }
    pub(super) fn is_pulse(self) -> bool {
        self.snap_direction.is_some_and(|d| d != 0.)
    }
    pub(super) fn same_pulse(self, delta: f32) -> bool {
        self.snap_direction == Some(delta.signum())
            && self.start.elapsed() < Duration::from_millis(45)
    }
    fn sample(self, now: Instant) -> (f32, bool) {
        if now < self.start {
            return (self.from, true);
        }
        let elapsed = now.saturating_duration_since(self.start);
        let duration = self.duration;
        if elapsed >= duration {
            return (self.target, false);
        }
        let remaining = 1. - elapsed.as_secs_f32() / duration.as_secs_f32();
        (
            self.target + (self.from - self.target) * remaining.powi(3),
            true,
        )
    }
}
pub(super) fn decode_offsets(
    bytes: &[u8],
    start: u32,
    count: u32,
) -> Option<std::sync::Arc<[f32]>> {
    let start = start as usize;
    let end = start.checked_add((count as usize).checked_mul(4)?)?;
    let mut values = Vec::new();
    for chunk in bytes.get(start..end)?.chunks_exact(4) {
        let offset = f32::from_ne_bytes(chunk.try_into().ok()?);
        if !offset.is_finite() {
            return None;
        }
        values.push(offset.max(0.));
    }
    values.sort_unstable_by(f32::total_cmp);
    values.dedup();
    (!values.is_empty()).then(|| values.into())
}
#[derive(Clone, PartialEq)]
pub(super) enum SnapGrid {
    Regular {
        step: f64,
        shift: f64,
    },
    Offsets {
        points: std::sync::Arc<[f32]>,
        free: u32,
    },
}
impl SnapGrid {
    pub(super) fn next(&self, offset: f32, delta: f32, limit: f32) -> f32 {
        let (step, shift) = match self {
            Self::Offsets { points, free } => {
                let first = points[0].min(limit);
                let last = points[points.len() - 1].min(limit);
                let raw = (offset + delta).clamp(0., limit);
                if free & 1 != 0 && (offset < first || (offset == first && delta < 0.)) {
                    return raw.min(first);
                }
                if free & 2 != 0 && (offset > last || (offset == last && delta > 0.)) {
                    return raw.max(last);
                }
                if delta > 0. {
                    let i = points.partition_point(|&x| x <= offset);
                    return points.get(i).copied().unwrap_or(limit).min(limit);
                }
                let i = points.partition_point(|&x| x < offset);
                return if i == 0 { 0. } else { points[i - 1] };
            }
            &Self::Regular { step, shift } => (step, shift),
        };
        let index = (offset as f64 + shift) / step;
        let nearest = index.round();
        let index = if ((index - nearest) * step).abs() < 0.001 {
            nearest
        } else {
            index
        };
        let target = if delta > 0. {
            index.floor() + 1.
        } else {
            index.ceil() - 1.
        };
        ((target * step - shift) as f32).clamp(0., limit)
    }
    pub(super) fn nearest(&self, offset: f32, limit: f32) -> f32 {
        match self {
            Self::Offsets { points, free } => {
                let i = points.partition_point(|&x| x < offset);
                if (i == 0 && free & 1 != 0) || (i == points.len() && free & 2 != 0) {
                    return offset;
                }
            }
            Self::Regular { step, shift } => {
                let index = ((offset as f64 + shift) / step).round();
                if ((index * step - shift) as f32 - offset).abs() < 0.001 {
                    return offset;
                }
            }
        }
        let lower = self.next(offset, -1., limit);
        let upper = match self {
            Self::Offsets { points, .. } => points
                .get(points.partition_point(|&x| x < offset))
                .copied()
                .unwrap_or(limit)
                .min(limit),
            _ => self.next(offset, 1., limit),
        };
        if offset - lower < upper - offset {
            lower
        } else {
            upper
        }
    }
    pub(super) fn settle(&self, offset: f32, limit: f32) -> Option<Wheel> {
        let target = self.nearest(offset, limit);
        (target != offset).then(|| Wheel {
            start: Instant::now() + Duration::from_millis(90),
            snap_direction: Some(0.),
            motion: Motion::Settle,
            ..Wheel::new(offset, target)
        })
    }
}
impl super::Node {
    pub(super) fn accumulate_line(&mut self, delta: f32) -> bool {
        let now = Instant::now();
        let previous = self
            .fractional_line
            .filter(|(at, x)| {
                now.duration_since(*at) < Duration::from_millis(250) && x.signum() == delta.signum()
            })
            .map_or(0., |(_, x)| x);
        let total = previous + delta;
        let full = total.abs() >= 48.;
        self.fractional_line = Some((
            now,
            if full {
                total - 48. * total.signum()
            } else {
                total
            },
        ));
        full
    }
    pub(super) fn snap_grid(&self) -> Option<SnapGrid> {
        let d = &self.data;
        if let Some(points) = &self.offsets {
            return Some(SnapGrid::Offsets {
                points: points.clone(),
                free: d.free_edges,
            });
        }
        let extent = if d.horizontal != 0 {
            d.layout.w
        } else {
            d.layout.h
        } as f64;
        let step = if d.snap_mode == 4 {
            extent
        } else {
            d.snap_interval as f64
        };
        if step <= 0. || d.snap_mode == 0 {
            return None;
        }
        let shift = match d.snap_mode {
            2 => (extent + step) * 0.5,
            3 => extent,
            _ => 0.,
        };
        Some(SnapGrid::Regular { step, shift })
    }
    pub(super) fn update_snap(&mut self, previous: Option<SnapGrid>) {
        let current = self.snap_grid();
        if self.data.scroll_disabled != 0 || previous != current {
            self.fractional_line = None;
            let Some(direction) = self.wheel.and_then(|w| w.snap_direction) else {
                return;
            };
            self.wheel = None;
            if self.data.scroll_disabled == 0
                && let Some(grid) = current
            {
                self.wheel = grid.settle(self.scroll, f32::MAX);
                if direction != 0.
                    && let Some(w) = &mut self.wheel
                {
                    w.start = Instant::now();
                }
            }
        }
    }
    pub(super) fn constrain_scroll(&mut self, limit: f32, attached: bool) {
        if let Some(requested) = self.pending_offset {
            self.scroll = requested.min(limit);
            if attached && requested <= limit {
                self.pending_offset = None;
            }
        }
        if !attached || self.scroll > limit {
            self.wheel = None;
            self.scroll = self.scroll.min(limit);
        } else if self.wheel.is_some_and(|wheel| wheel.target > limit) {
            self.wheel = self.wheel.filter(|_| self.scroll < limit).map(|w| Wheel {
                motion: w.motion,
                ..Wheel::new(self.scroll, limit)
            });
        }
    }
}

type FlowShifts = HashMap<(i32, bool), f32>;

struct ActionSlot {
    scroller: i32,
    start: f32,
    end: f32,
    visible: bool,
}

impl super::Node {
    fn axis_interval(&self, bounds: super::Rect) -> (f32, f32, f32) {
        let layout = self.data.layout;
        if self.data.horizontal != 0 {
            (bounds.left, bounds.right, layout.w)
        } else {
            (bounds.top, bounds.bottom, layout.h)
        }
    }

    fn accepts_focus(&self) -> bool {
        match self.data.kind {
            6 => self.data.input_limit > 0,
            1 | 5 => self.data.tab_stop == 1,
            _ => false,
        }
    }
}

impl Scene {
    fn action_slot(&self, mut tag: i32) -> Option<ActionSlot> {
        let l = self.nodes[&tag].data.layout;
        let mut bounds = super::Rect::from_wh(l.w, l.h);
        while tag != 1 {
            let child = &self.nodes[&tag];
            if child.data.kind == 9 {
                break;
            }
            bounds = child.matrix().map_rect(bounds).0;
            tag = child.parent?;
            let parent = &self.nodes[&tag];
            if parent.data.kind == 5 {
                let (start, end, extent) = parent.axis_interval(bounds);
                return Some(ActionSlot {
                    scroller: tag,
                    start,
                    end,
                    visible: start < parent.scroll + extent && end > parent.scroll,
                });
            }
        }
        None
    }
    fn flow_shifts(&self, before: &Scene) -> FlowShifts {
        let mut shifts = FlowShifts::new();
        for (&parent, node) in &self.nodes {
            if node.children.len() < 2
                || !before.nodes.get(&parent).is_some_and(|old| {
                    old.data.generation == node.data.generation && old.children == node.children
                })
            {
                continue;
            }
            for pair in node.children.windows(2) {
                let (a, b) = (pair[0], pair[1]);
                if [a, b]
                    .iter()
                    .any(|id| self.nodes[id].data.generation != before.nodes[id].data.generation)
                {
                    continue;
                }
                for horizontal in [false, true] {
                    let metrics = |scene: &Scene| {
                        let prev = scene.nodes[&a].data.layout;
                        let next = scene.nodes[&b].data.layout;
                        if horizontal {
                            (prev.x, prev.w, next.x)
                        } else {
                            (prev.y, prev.h, next.y)
                        }
                    };
                    let (origin, size, start) = metrics(before);
                    let (next_origin, next_size, next_start) = metrics(self);
                    let gap = start - (origin + size);
                    let next_gap = next_start - (next_origin + next_size);
                    if next_start != start
                        && (origin == next_origin || shifts.contains_key(&(a, horizontal)))
                        && gap >= 0.
                        && next_gap >= 0.
                        && (next_gap - gap).abs() <= 0.01
                    {
                        shifts.insert((b, horizontal), next_start - start);
                    }
                }
            }
        }
        shifts
    }
    fn displaced_action(
        &self,
        before: &Scene,
        mut tag: i32,
        shifts: &OnceCell<FlowShifts>,
    ) -> bool {
        while let (Some(old), Some(new)) = (before.action_slot(tag), self.action_slot(tag)) {
            let branch = tag;
            if old.scroller != new.scroller {
                return false;
            }
            tag = new.scroller;
            let parent = &self.nodes[&tag];
            let previous = &before.nodes[&tag];
            if previous.data.generation != parent.data.generation {
                return true;
            }
            if previous.data.horizontal == parent.data.horizontal
                && (!old.visible || !new.visible)
                && old.start != new.start
                && (old.end <= new.start || new.end <= old.start)
            {
                let extent = |scene: &Scene| {
                    let (w, h) = scene.content_size(tag);
                    if parent.data.horizontal == 0 { h } else { w }
                };
                let growth = extent(self) - extent(before);
                let delta = new.start - old.start;
                if growth != 0. && (delta - growth).abs() <= 0.01 {
                    continue;
                }
                let shifts = shifts.get_or_init(|| self.flow_shifts(before));
                let in_flow = std::iter::successors(Some(branch), |id| self.nodes[id].parent)
                    .take_while(|id| *id != tag)
                    .any(|id| {
                        shifts
                            .get(&(id, parent.data.horizontal != 0))
                            .is_some_and(|offset| (delta - offset).abs() <= 0.01)
                    });
                if !in_flow {
                    return true;
                }
            }
        }
        false
    }
    pub(super) fn retire_displaced_actions(&mut self, before: &Scene) -> Option<()> {
        let mut displaced = Vec::new();
        let shifts = OnceCell::new();
        for (&tag, node) in &self.nodes {
            if let Some(previous) = before.nodes.get(&tag)
                && previous.action_id == node.action_id
                && (node.accepts_focus() || previous.accepts_focus() || node.data.kind == 10)
                && self.displaced_action(before, tag, &shifts)
            {
                displaced.push(tag);
            }
        }
        for tag in displaced {
            self.action_serial = self.action_serial.checked_add(1)?;
            let node = self.nodes.get_mut(&tag)?;
            node.action_id = self.action_serial;
            node.focused = false;
            if node.data.kind == 6 {
                node.editor = super::editor::Editor::at(node.text.len());
            }
        }
        Some(())
    }
    pub(super) fn can_focus(&self, tag: i32) -> bool {
        let d = self.nodes[&tag].data;
        if d.layout.w <= 0.
            || d.layout.h <= 0.
            || d.pointer_events == 2
            || !self.nodes[&tag].accepts_focus()
        {
            return false;
        }
        self.pointer_path(tag)
    }
    pub(super) fn pointer_path(&self, tag: i32) -> bool {
        #[cfg(feature = "runtime")]
        if !self.in_active_overlay(tag) {
            return false;
        }
        let mut current = tag;
        while current != 1 {
            let node = &self.nodes[&current];
            let data = node.data;
            if data.kind == 9 {
                return true;
            }
            if data.screen_hidden != 0
                || data.opacity == 0.
                || data.pointer_events == 1
                || (current != tag && data.pointer_events == 3)
            {
                return false;
            }
            let Some(parent) = node.parent else {
                return false;
            };
            current = parent;
        }
        true
    }
    #[cfg(any(feature = "runtime", test))]
    pub(crate) fn wheel_start(&self) -> Option<Instant> {
        self.nodes
            .values()
            .filter_map(|n| n.wheel.map(|w| w.start))
            .min()
    }
    pub(crate) fn advance_wheel(&mut self, now: Instant) -> bool {
        let mut active = false;
        for node in self.nodes.values_mut() {
            if let Some(wheel) = node.wheel {
                let (offset, moving) = wheel.sample(now);
                node.scroll = offset;
                if !moving {
                    #[cfg(feature = "runtime")]
                    if wheel.motion == Motion::Command {
                        node.scroll_events.push(ScrollPhase::AnimationEnd(offset));
                    }
                    node.wheel = None;
                }
                active |= moving;
            }
        }
        active
    }
    pub(super) fn maintain_anchor(&mut self, old: &Self, tag: i32, limit: f32) {
        let Some(before) = old.nodes.get(&tag) else {
            return;
        };
        let after = &self.nodes[&tag];
        if before.data.generation != after.data.generation
            || before.data.horizontal != after.data.horizontal
            || before.data.anchor_from != after.data.anchor_from
            || after.pending_offset.is_some()
            || !old.mounted(tag)
            || !self.mounted(tag)
        {
            return;
        }
        let Some(&content) = before
            .children
            .iter()
            .find(|tag| old.nodes[tag].data.kind != 14)
        else {
            return;
        };
        if after
            .children
            .iter()
            .find(|tag| self.nodes[tag].data.kind != 14)
            != Some(&content)
            || old.nodes[&content].data.generation != self.nodes[&content].data.generation
        {
            return;
        }
        let bounds = |n: &super::Node| {
            let l = n.data.layout;
            before.axis_interval(n.matrix().map_rect(super::Rect::from_wh(l.w, l.h)).0)
        };
        let skip = (after.data.anchor_from - 1) as usize;
        let mut candidates: Vec<_> = old.nodes[&content]
            .children
            .iter()
            .map(|id| &old.nodes[id])
            .collect();
        if skip != 0 {
            candidates.sort_by(|a, b| bounds(a).0.total_cmp(&bounds(b).0));
        }
        let Some(slice) = candidates.get(skip..) else {
            return;
        };
        let Some(&first) = slice.first() else {
            return;
        };
        let anchor = if first.data.layout.w == 0.
            && first.data.layout.h == 0.
            && bounds(first).1 > before.scroll
        {
            first
        } else {
            slice
                .iter()
                .copied()
                .filter(|n| bounds(n).1 > before.scroll)
                .min_by(|a, b| bounds(a).1.total_cmp(&bounds(b).1))
                .unwrap_or_else(|| slice[slice.len() - 1])
        };
        let Some(current) = self.nodes.get(&anchor.data.tag) else {
            return;
        };
        if current.parent != Some(content) || current.data.generation != anchor.data.generation {
            return;
        }
        let delta = bounds(current).0 - bounds(anchor).0;
        if !delta.is_finite() || delta.abs() < 0.01 {
            return;
        }
        let visible = self.attached(tag);
        let node = self.nodes.get_mut(&tag).unwrap();
        node.scroll = (before.scroll + delta).clamp(0., limit);
        if node
            .data
            .autoscroll_threshold
            .checked_sub(1)
            .is_some_and(|t| before.scroll <= t as f32)
        {
            if visible {
                node.wheel = (node.scroll > 0.).then(|| Wheel::command(node.scroll, 0.));
            } else {
                node.scroll = 0.;
                node.wheel = None;
            }
        } else if let Some(w) = &mut node.wheel {
            w.from += delta;
            w.target = (w.target + delta).clamp(0., limit);
        }
    }
    pub(super) fn content_size(&self, tag: i32) -> (f32, f32) {
        self.nodes[&tag]
            .children
            .iter()
            .filter(|child| self.nodes[child].data.kind != 14)
            .fold((0., 0.), |(w, h), child| {
                let l = self.nodes[child].data.layout;
                (w.max(l.x + l.w), h.max(l.y + l.h))
            })
    }
}

#[cfg(any(feature = "runtime", test))]
impl Scene {
    fn reveal_path(&self, mut tag: i32) -> Option<Vec<(i32, f32)>> {
        let l = self.nodes[&tag].data.layout;
        let mut bounds = super::Rect::from_wh(l.w, l.h);
        let mut changes = Vec::new();
        while tag != 1 {
            let child = &self.nodes[&tag];
            if child.data.kind == 9 {
                break;
            }
            bounds = child.matrix().map_rect(bounds).0;
            tag = child.parent?;
            let parent = &self.nodes[&tag];
            let l = parent.data.layout;
            if parent.data.kind == 5 {
                let mut offset = parent.scroll;
                if parent.data.scroll_disabled == 0 {
                    let (start, end, extent) = parent.axis_interval(bounds);
                    offset = if start < offset || end - start > extent {
                        start
                    } else {
                        offset.max(end - extent)
                    };
                    offset = offset.clamp(0., self.scroll_limit(tag));
                    if offset != parent.scroll
                        || parent.wheel.is_some()
                        || parent.pending_offset.is_some()
                    {
                        changes.push((tag, offset));
                    }
                }
                bounds.offset(parent.axis(-offset));
            }
            if (parent.data.style.clip == 1 || parent.data.kind == 5)
                && !bounds.intersect(super::Rect::from_wh(l.w, l.h))
            {
                return None;
            }
        }
        Some(changes)
    }
    pub(super) fn tab_target(&mut self, reverse: bool) -> Option<i32> {
        let mut stack = vec![1];
        let mut order = Vec::new();
        while let Some(tag) = stack.pop() {
            let n = &self.nodes[&tag];
            if n.focused || n.data.tab_stop != 0 {
                order.push(tag);
            }
            stack.extend(n.children.iter().rev().copied());
        }
        if reverse {
            order.reverse();
        }
        if let Some(current) = order.iter().position(|tag| self.nodes[tag].focused) {
            order.rotate_left(current + 1);
        }
        for tag in order {
            if self.nodes[&tag].data.tab_stop == 0 || !self.can_focus(tag) {
                continue;
            }
            if self.reveal_target(tag) {
                return Some(tag);
            }
        }
        None
    }
    pub(crate) fn reveal_target(&mut self, tag: i32) -> bool {
        let Some(changes) = self.reveal_path(tag) else {
            return false;
        };
        for (ancestor, y) in changes {
            let node = self.nodes.get_mut(&ancestor).unwrap();
            node.wheel = None;
            node.pending_offset = None;
            node.scroll = y;
        }
        true
    }
}
#[cfg(any(feature = "runtime", test))]
#[derive(Clone, Copy, Debug, PartialEq)]
enum KeyMove {
    Line(f32),
    Page(f32),
    Start,
    End,
}
#[cfg(any(feature = "runtime", test))]
fn key_move(key: &winit::keyboard::Key) -> Option<(bool, KeyMove)> {
    use winit::keyboard::{Key, NamedKey};
    Some(match key {
        Key::Named(NamedKey::ArrowUp) => (false, KeyMove::Line(-40.)),
        Key::Named(NamedKey::ArrowDown) => (false, KeyMove::Line(40.)),
        Key::Named(NamedKey::ArrowLeft) => (true, KeyMove::Line(-40.)),
        Key::Named(NamedKey::ArrowRight) => (true, KeyMove::Line(40.)),
        Key::Named(NamedKey::PageUp) => (false, KeyMove::Page(-1.)),
        Key::Named(NamedKey::PageDown) => (false, KeyMove::Page(1.)),
        Key::Named(NamedKey::Home) => (false, KeyMove::Start),
        Key::Named(NamedKey::End) => (false, KeyMove::End),
        _ => return None,
    })
}
#[cfg(any(feature = "runtime", test))]
impl Scene {
    fn key_scroll(&mut self, horizontal: bool, m: KeyMove) -> Option<(i32, f32)> {
        let mut tag = self
            .nodes
            .iter()
            .find_map(|(&tag, n)| n.focused.then_some(tag));
        while let Some(current) = tag {
            let node = &self.nodes[&current];
            tag = node.parent;
            let d = node.data;
            if d.kind == 9 {
                break;
            }
            if d.kind != 5 || d.scroll_disabled != 0 || (d.horizontal != 0) != horizontal {
                continue;
            }
            let limit = self.scroll_limit(current);
            let base = node.wheel.map_or(node.scroll, |w| w.target);
            let sign = self.scroll_sign(current);
            let target = match m {
                KeyMove::Start if sign < 0. => limit,
                KeyMove::End if sign < 0. => 0.,
                KeyMove::Start => 0.,
                KeyMove::End => limit,
                KeyMove::Line(delta) | KeyMove::Page(delta) => {
                    let delta = delta * sign;
                    let extent = if horizontal { d.layout.w } else { d.layout.h };
                    let delta = if matches!(m, KeyMove::Page(_)) {
                        delta * (extent * 0.875).max(40.)
                    } else {
                        delta
                    };
                    node.snap_grid()
                        .map_or((base + delta).clamp(0., limit), |g| {
                            g.next(base, delta, limit)
                        })
                }
            };
            if target == base {
                continue;
            }
            let node = self.nodes.get_mut(&current)?;
            node.wheel = Some(Wheel::command(node.scroll, target));
            node.pending_offset = None;
            node.fractional_line = None;
            return Some((current, target));
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::{Layout, Mutation, Node};

    #[test]
    fn explicit_offsets_and_free_edges() {
        let mut bytes = vec![0xff];
        for x in [245f32, 80., 245., 390.] {
            bytes.extend(x.to_ne_bytes());
        }
        let points = decode_offsets(&bytes, 1, 4).unwrap();
        assert_eq!(&*points, &[80., 245., 390.]);
        assert!(decode_offsets(&bytes, 2, 4).is_none());
        assert!(decode_offsets(&f32::NAN.to_ne_bytes(), 0, 1).is_none());
        for free in 0..=3 {
            let grid = SnapGrid::Offsets {
                points: points.clone(),
                free,
            };
            assert_eq!(
                grid.nearest(22., 500.),
                if free & 1 == 0 { 0. } else { 22. }
            );
            assert_eq!(
                grid.nearest(451., 500.),
                if free & 2 == 0 { 500. } else { 451. }
            );
            assert_eq!(grid.nearest(245., 500.), 245.);
            assert_eq!(grid.nearest(212., 500.), 245.);
            assert_eq!(grid.next(80., 48., 500.), 245.);
            assert_eq!(grid.next(245., -48., 500.), 80.);
        }
    }
    #[test]
    fn fractional_grid_and_pixel_settle() {
        let grid = SnapGrid::Regular {
            step: 72.5,
            shift: 0.,
        };
        assert_eq!(grid.next(72.5, 1., 160.), 145.);
        assert_eq!(grid.next(160., -1., 160.), 145.);
        assert_eq!(grid.next(145., 1., 160.), 160.);
        assert!(grid.settle(145., 160.).is_none());
        let settle = grid.settle(155., 160.).unwrap();
        assert_eq!(
            settle.sample(settle.start - Duration::from_millis(30)),
            (155., true)
        );
        assert_eq!(
            settle.sample(settle.start + Duration::from_millis(120)),
            (160., false)
        );
        assert_eq!(grid.settle(21., 160.).unwrap().target, 0.);
    }
    #[test]
    fn deferred_offset_and_shrinking_target() {
        let mut n = Node {
            pending_offset: Some(125.),
            ..Default::default()
        };
        for (limit, want) in [(0., 0.), (25., 25.), (300., 125.), (30., 30.), (300., 30.)] {
            n.constrain_scroll(limit, true);
            assert_eq!(n.scroll, want);
        }
        n.scroll = 100.;
        n.wheel = Some(Wheel::new(0., 300.));
        n.constrain_scroll(150., true);
        let wheel = n.wheel.unwrap();
        assert_eq!(wheel.sample(wheel.start).0, 100.);
        assert_eq!(wheel.sample(wheel.start + Duration::from_secs(1)).0, 150.);
    }
    fn nested_scene() -> Scene {
        let mut s = Scene::new(1);
        for (tag, parent, kind, y, h) in [
            (2, 1, 5, 0., 100.),
            (3, 2, 1, 0., 300.),
            (4, 3, 5, 0., 60.),
            (5, 4, 1, 0., 80.),
            (6, 3, 1, 230., 40.),
        ] {
            let data = Mutation {
                tag,
                kind,
                tab_stop: u32::from(tag == 6),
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
    #[test]
    fn recycled_actions_lose_identity_without_blurring_scrolled_or_renamed_controls() {
        let mut before = nested_scene();
        before.nodes.get_mut(&6).unwrap().focused = true;
        for (y, scroll, displaced) in [(230., 200., false), (225., 0., false), (20., 0., true)] {
            let mut after = before.clone();
            after.nodes.get_mut(&2).unwrap().scroll = scroll;
            let target = after.nodes.get_mut(&6).unwrap();
            target.label = "Updated".to_owned();
            target.data.layout.y = y;
            after.retire_displaced_actions(&before).unwrap();
            assert_eq!(after.nodes[&6].focused, !displaced);
            assert_eq!(after.nodes[&6].action_id, u32::from(displaced));
        }
        before.nodes.get_mut(&2).unwrap().scroll = 200.;
        let mut after = before.clone();
        after.nodes.get_mut(&2).unwrap().scroll = 0.;
        after.nodes.get_mut(&6).unwrap().data.layout.y = 30.;
        after.retire_displaced_actions(&before).unwrap();
        assert!(after.nodes[&6].focused);
    }
    #[test]
    fn content_growth_and_shrinkage_preserve_displaced_form_controls() {
        for y in [60., 230.] {
            let mut before = nested_scene();
            let node = before.nodes.get_mut(&6).unwrap();
            node.data.layout.y = y;
            node.focused = true;
            let mut after = before.clone();
            after.nodes.get_mut(&6).unwrap().data.layout.y += 64.;
            after.nodes.get_mut(&3).unwrap().data.layout.h += 64.;
            after.retire_displaced_actions(&before).unwrap();
            assert!(after.nodes[&6].focused);
            before.retire_displaced_actions(&after).unwrap();
            assert!(before.nodes[&6].focused);
        }
    }
    #[test]
    fn adjacent_resize_preserves_actions_without_content_growth() {
        let mut before = nested_scene();
        let target = before.nodes.get_mut(&6).unwrap();
        target.focused = true;
        target.data.layout.y = 64.;
        for horizontal in [false, true] {
            if horizontal {
                before.nodes.get_mut(&2).unwrap().data.horizontal = 1;
                for id in [3, 4, 6] {
                    let l = &mut before.nodes.get_mut(&id).unwrap().data.layout;
                    l.x = l.y;
                    l.w = l.h;
                }
            }
            let mut after = before.clone();
            if horizontal {
                after.nodes.get_mut(&4).unwrap().data.layout.w += 150.;
                after.nodes.get_mut(&6).unwrap().data.layout.x += 150.;
            } else {
                after.nodes.get_mut(&4).unwrap().data.layout.h += 150.;
                after.nodes.get_mut(&6).unwrap().data.layout.y += 150.;
            }
            after.retire_displaced_actions(&before).unwrap();
            assert!(after.nodes[&6].focused);
            before.retire_displaced_actions(&after).unwrap();
            assert!(before.nodes[&6].focused);
            after.nodes.get_mut(&4).unwrap().data.generation += 1;
            after.retire_displaced_actions(&before).unwrap();
            assert!(!after.nodes[&6].focused);
        }
    }
    #[test]
    fn reflow_preserves_a_nested_action_only_at_its_original_local_position() {
        let mut before = nested_scene();
        let mut child = before.nodes[&6].clone();
        child.data.tag = 7;
        child.data.layout.y = 4.;
        child.data.layout.h = 16.;
        child.parent = Some(6);
        child.focused = true;
        before.nodes.insert(7, child);
        let wrapper = before.nodes.get_mut(&6).unwrap();
        wrapper.data.tab_stop = 0;
        wrapper.data.layout.y = 64.;
        wrapper.children.push(7);
        let mut after = before.clone();
        after.nodes.get_mut(&4).unwrap().data.layout.h += 150.;
        after.nodes.get_mut(&6).unwrap().data.layout.y += 150.;
        after.retire_displaced_actions(&before).unwrap();
        assert!(after.nodes[&7].focused);
        assert_eq!(before.nodes[&7].action_id, after.nodes[&7].action_id);
        after.nodes.get_mut(&7).unwrap().data.layout.y += 16.;
        after.retire_displaced_actions(&before).unwrap();
        assert!(!after.nodes[&7].focused);
        assert_ne!(before.nodes[&7].action_id, after.nodes[&7].action_id);
    }
    #[test]
    fn moving_adjacent_cells_together_is_not_a_resize() {
        let mut before = nested_scene();
        before.nodes.get_mut(&6).unwrap().focused = true;
        let mut after = before.clone();
        for id in [4, 6] {
            after.nodes.get_mut(&id).unwrap().data.layout.y += 150.;
        }
        after.retire_displaced_actions(&before).unwrap();
        assert!(!after.nodes[&6].focused);
    }
    #[test]
    fn outer_slot_retires_nested_actions_but_inner_scroll_does_not() {
        let mut before = nested_scene();
        before.nodes.get_mut(&4).unwrap().data.horizontal = 1;
        let child = before.nodes.get_mut(&5).unwrap();
        child.data.tab_stop = 1;
        child.focused = true;
        let mut after = before.clone();
        after.nodes.get_mut(&4).unwrap().scroll = 10.;
        after.retire_displaced_actions(&before).unwrap();
        assert!(after.nodes[&5].focused);
        after.nodes.get_mut(&4).unwrap().data.layout.y = 150.;
        after.retire_displaced_actions(&before).unwrap();
        assert!(!after.nodes[&5].focused);
        assert_ne!(before.nodes[&5].action_id, after.nodes[&5].action_id);
    }
    #[test]
    fn recycled_menu_owner_retires_even_without_a_focusable_child() {
        let mut before = nested_scene();
        let menu = before.nodes.get_mut(&6).unwrap();
        menu.data.kind = 10;
        menu.data.tab_stop = 0;
        let mut after = before.clone();
        after.nodes.get_mut(&6).unwrap().data.layout.y = 20.;
        after.retire_displaced_actions(&before).unwrap();
        assert_ne!(before.nodes[&6].action_id, after.nodes[&6].action_id);
    }
    #[test]
    fn offscreen_displacement_retires_editor_even_without_tab_stop() {
        let mut before = nested_scene();
        let field = before.nodes.get_mut(&6).unwrap();
        field.data.kind = 6;
        field.data.tab_stop = 0;
        field.data.input_limit = 100;
        field.focused = true;
        field.set_input_text("value");
        let mut after = before.clone();
        after.nodes.get_mut(&6).unwrap().data.layout.y = 400.;
        after.retire_displaced_actions(&before).unwrap();
        let editor = &after.nodes[&6];
        assert!(!editor.focused);
        assert_ne!(editor.action_id, before.nodes[&6].action_id);
        assert_eq!(editor.text, "value");
    }
    #[test]
    fn nested_pan_consumes_only_remaining_distance() {
        let mut s = nested_scene();
        let t = Instant::now();
        let mut p = s.begin_pan(10., 50., t).unwrap();
        for (y, inner, outer) in [(12., 20., 18.), (2., 20., 28.), (39., 0., 11.)] {
            s.move_pan(&mut p, 10., y, t).unwrap();
            assert_eq!((s.nodes[&4].scroll, s.nodes[&2].scroll), (inner, outer));
        }
        s.cancel_pan(p);
        assert!(s.nodes[&4].wheel.is_none() && s.nodes[&2].wheel.is_none());
    }
    #[test]
    fn middle_click_preserves_pending_snap() {
        let mut s = nested_scene();
        s.nodes.get_mut(&4).unwrap().data.snap_mode = 4;
        s.scroll(10., 10., (0., -13.), false);
        let start = s.nodes[&4].wheel.unwrap().start;
        let p = s.begin_pan(10., 10., start).unwrap();
        s.end_pan(p, start);
        s.advance_wheel(start + Duration::from_secs(1));
        assert_eq!(s.nodes[&4].scroll, 20.);
    }
    #[test]
    fn pan_coasts_only_after_recent_motion() {
        for (delay, expected) in [(15, 140.), (150, 20.)] {
            let mut s = nested_scene();
            let start = Instant::now();
            let mut pan = s.begin_pan(10., 90., start).unwrap();
            let now = start + Duration::from_millis(20);
            s.move_pan(&mut pan, 10., 70., now).unwrap();
            assert_eq!(s.nodes[&2].scroll, 20.);
            s.end_pan(pan, now + Duration::from_millis(delay));
            s.advance_wheel(now + Duration::from_secs(1));
            assert_eq!(s.nodes[&2].scroll, expected);
        }
    }
    #[test]
    fn paging_flick_and_cancel() {
        for (elapsed, cancel, expected) in [(10, false, 100.), (100, false, 100.), (10, true, 0.)] {
            let mut s = nested_scene();
            s.nodes.get_mut(&2).unwrap().data.snap_mode = 4;
            let start = Instant::now();
            let mut pan = s.begin_pan(10., 90., start).unwrap();
            let now = start + Duration::from_millis(elapsed);
            s.move_pan(&mut pan, 10., 70., now).unwrap();
            if cancel {
                s.cancel_pan(pan);
            } else {
                s.end_pan(pan, now);
            }
            s.advance_wheel(Instant::now() + Duration::from_secs(1));
            assert_eq!(s.nodes[&2].scroll, expected);
        }
    }
    #[test]
    fn fractional_lines_and_mixed_pulses() {
        let mut s = nested_scene();
        s.nodes.get_mut(&4).unwrap().data.snap_mode = 4;
        for _ in 0..3 {
            assert_eq!(s.scroll(10., 10., (0., -12.), true), None);
        }
        assert_eq!(s.scroll(10., 10., (0., -12.), true), Some(20.));
        let start = s.nodes[&4].wheel.unwrap().start;
        s.advance_wheel(start + Duration::from_millis(10));
        assert_eq!(s.scroll(10., 10., (0., -2.), false), Some(2.));
        assert_eq!(s.nodes[&4].wheel.unwrap().target, 20.);
        s.advance_wheel(start + Duration::from_millis(150));
        assert_eq!(s.nodes[&4].scroll, 20.);
    }
    #[test]
    fn pixel_input_replaces_pending_snap() {
        let mut s = nested_scene();
        s.nodes.get_mut(&4).unwrap().data.snap_mode = 4;
        assert_eq!(s.scroll(10., 10., (0., -7.), false), Some(7.));
        assert_eq!(s.nodes[&4].wheel.unwrap().target, 0.);
        assert_eq!(s.scroll(10., 10., (0., -6.), false), Some(13.));
        let wheel = s.nodes[&4].wheel.unwrap();
        assert_eq!(wheel.target, 20.);
        assert_eq!(s.wheel_start(), Some(wheel.start));
        assert!(s.advance_wheel(wheel.start));
        assert_eq!(s.nodes[&4].scroll, 13.);
        assert!(!s.advance_wheel(wheel.start + Duration::from_millis(120)));
        assert_eq!(s.nodes[&4].scroll, 20.);
        assert_eq!(s.scroll(10., 10., (0., -10.), false), Some(10.));
        assert_eq!(s.nodes[&2].scroll, 10.);
    }
    #[test]
    fn anchor_respects_minimum_generation_and_top_threshold() {
        let mut old = nested_scene();
        let scroll = old.nodes.get_mut(&2).unwrap();
        scroll.data.anchor_from = 2;
        scroll.data.autoscroll_threshold = 11;
        scroll.scroll = 10.;
        let mut next = old.clone();
        next.nodes.get_mut(&4).unwrap().data.layout.y += 50.;
        next.nodes.get_mut(&6).unwrap().data.layout.y += 20.;
        next.maintain_anchor(&old, 2, 200.);
        assert_eq!(next.nodes[&2].scroll, 30.);
        assert_eq!(next.nodes[&2].wheel.unwrap().target, 0.);
        let mut replaced = old.clone();
        let row = &mut replaced.nodes.get_mut(&6).unwrap().data;
        row.generation += 1;
        row.layout.y += 20.;
        replaced.maintain_anchor(&old, 2, 200.);
        assert_eq!(replaced.nodes[&2].scroll, 10.);
        assert!(replaced.nodes[&2].wheel.is_none());
    }
    #[test]
    fn hidden_anchor_applies_threshold_without_starting_animation() {
        let mut old = nested_scene();
        let scroll = old.nodes.get_mut(&2).unwrap();
        scroll.data.anchor_from = 1;
        scroll.data.autoscroll_threshold = 11;
        scroll.scroll = 10.;
        old.nodes.get_mut(&1).unwrap().children.push(7);
        let mut screen = Node {
            parent: Some(1),
            ..Default::default()
        };
        screen.data.kind = 8;
        screen.data.tag = 7;
        screen.data.screen_hidden = 1;
        screen.children.push(2);
        old.nodes.insert(7, screen);
        old.nodes
            .get_mut(&1)
            .unwrap()
            .children
            .retain(|&id| id != 2);
        old.nodes.get_mut(&2).unwrap().parent = Some(7);
        assert!(!old.attached(2) && old.mounted(2));
        let mut next = old.clone();
        next.nodes.get_mut(&4).unwrap().data.layout.y += 20.;
        next.maintain_anchor(&old, 2, 200.);
        assert_eq!(next.nodes[&2].scroll, 0.);
        assert!(next.nodes[&2].wheel.is_none());
    }
    #[test]
    fn horizontal_anchor_uses_transformed_zero_sized_child() {
        let mut old = nested_scene();
        let scroll = old.nodes.get_mut(&2).unwrap();
        scroll.data.anchor_from = 1;
        scroll.data.horizontal = 1;
        scroll.scroll = 15.;
        let marker = &mut old.nodes.get_mut(&4).unwrap().data.layout;
        marker.w = 0.;
        marker.h = 0.;
        marker.x = 10_000_000.;
        let mut next = old.clone();
        next.nodes.get_mut(&4).unwrap().data.affine[4] = 24.;
        next.maintain_anchor(&old, 2, 200.);
        assert_eq!(next.nodes[&2].scroll, 39.);
    }
    #[test]
    fn inverted_scroll_maps_screen_directions_through_ancestors() {
        let mut s = nested_scene();
        s.nodes.get_mut(&4).unwrap().data.affine[3] = -1.;
        assert_eq!(s.scroll_sign(4), -1.);
        s.nodes.get_mut(&2).unwrap().data.affine[3] = -1.;
        assert_eq!(s.scroll_sign(4), 1.);
        assert_eq!(s.scroll_sign(2), -1.);
        s.nodes.get_mut(&2).unwrap().focused = true;
        assert_eq!(s.key_scroll(false, KeyMove::Line(-40.)), Some((2, 40.)));
        assert_eq!(s.key_scroll(false, KeyMove::End), Some((2, 0.)));
    }
    #[test]
    fn nested_wheel_and_tab() {
        let mut s = nested_scene();
        assert_eq!(s.scroll(10., 10., (0., -48.), true), Some(28.));
        let start = s.nodes[&2].wheel.unwrap().start;
        assert!(s.advance_wheel(start + Duration::from_millis(45)));
        assert!(s.nodes[&4].scroll > 0. && s.nodes[&4].scroll < 20.);
        assert!(!s.advance_wheel(start + Duration::from_millis(120)));
        assert_eq!((s.nodes[&4].scroll, s.nodes[&2].scroll), (20., 28.));
        s.nodes.get_mut(&4).unwrap().data.scroll_disabled = 1;
        assert_eq!(s.scroll(10., 10., (0., 12.5), false), Some(15.5));
        s.nodes.get_mut(&4).unwrap().wheel = Some(Wheel::new(20., 0.));
        assert_eq!(s.tab_target(false), Some(6));
        assert!(s.nodes[&4].wheel.is_some());
        assert_eq!(s.nodes[&2].scroll, 170.);
        s.nodes.get_mut(&3).unwrap().data.screen_hidden = 1;
        assert_eq!(s.tab_target(true), None);
    }
    #[test]
    fn scroll_keys_name_their_axis_and_move() {
        use winit::keyboard::{Key, NamedKey};
        for (name, horizontal, m) in [
            (NamedKey::ArrowUp, false, KeyMove::Line(-40.)),
            (NamedKey::ArrowDown, false, KeyMove::Line(40.)),
            (NamedKey::ArrowLeft, true, KeyMove::Line(-40.)),
            (NamedKey::ArrowRight, true, KeyMove::Line(40.)),
            (NamedKey::PageUp, false, KeyMove::Page(-1.)),
            (NamedKey::PageDown, false, KeyMove::Page(1.)),
            (NamedKey::Home, false, KeyMove::Start),
            (NamedKey::End, false, KeyMove::End),
        ] {
            assert_eq!(key_move(&Key::Named(name)), Some((horizontal, m)));
        }
        for name in [
            NamedKey::Space,
            NamedKey::Tab,
            NamedKey::Enter,
            NamedKey::F1,
        ] {
            assert_eq!(key_move(&Key::Named(name)), None);
        }
        assert_eq!(key_move(&Key::Character("a".into())), None);
    }
    #[test]
    fn keys_scroll_the_closest_ancestor_that_can_move() {
        let mut s = nested_scene();
        assert_eq!(s.key_scroll(false, KeyMove::End), None);
        s.nodes.get_mut(&6).unwrap().focused = true;
        assert_eq!(s.key_scroll(true, KeyMove::End), None);
        assert_eq!(s.key_scroll(false, KeyMove::Line(-40.)), None);
        assert_eq!(s.key_scroll(false, KeyMove::Line(40.)), Some((2, 40.)));
        assert_eq!(
            (s.nodes[&2].scroll, s.nodes[&2].wheel.unwrap().target),
            (0., 40.)
        );
        assert_eq!(s.key_scroll(false, KeyMove::Page(1.)), Some((2, 127.5)));
        assert_eq!(s.key_scroll(false, KeyMove::Page(-1.)), Some((2, 40.)));
        assert_eq!(s.key_scroll(false, KeyMove::End), Some((2, 200.)));
        assert_eq!(s.key_scroll(false, KeyMove::Page(1.)), None);
        assert_eq!(s.key_scroll(false, KeyMove::Start), Some((2, 0.)));
        assert_eq!(s.key_scroll(false, KeyMove::Page(-1.)), None);
        assert_eq!(s.nodes[&4].scroll, 0.);
    }
    #[test]
    fn keys_pass_an_inner_edge_and_a_disabled_or_cross_axis_view() {
        let mut s = nested_scene();
        s.nodes.get_mut(&5).unwrap().focused = true;
        for (m, want) in [
            (KeyMove::Line(40.), Some((4, 20.))),
            (KeyMove::Line(40.), Some((2, 40.))),
            (KeyMove::End, Some((2, 200.))),
            (KeyMove::Line(-40.), Some((4, 0.))),
            (KeyMove::Line(-40.), Some((2, 160.))),
            (KeyMove::Start, Some((2, 0.))),
            (KeyMove::Line(-40.), None),
        ] {
            assert_eq!(s.key_scroll(false, m), want, "{m:?}");
        }
        let inner = s.nodes.get_mut(&4).unwrap();
        inner.data.scroll_disabled = 1;
        assert_eq!(s.key_scroll(false, KeyMove::Line(40.)), Some((2, 40.)));
        let inner = s.nodes.get_mut(&4).unwrap();
        inner.data.scroll_disabled = 0;
        inner.data.horizontal = 1;
        assert_eq!(s.key_scroll(true, KeyMove::Line(40.)), None);
        assert_eq!(s.key_scroll(false, KeyMove::Line(-40.)), Some((2, 0.)));
    }
    #[test]
    fn keys_continue_a_running_scroll_and_follow_its_snap_grid() {
        let mut s = nested_scene();
        s.nodes.get_mut(&6).unwrap().focused = true;
        s.nodes.get_mut(&2).unwrap().data.snap_mode = 4;
        assert_eq!(s.key_scroll(false, KeyMove::Line(40.)), Some((2, 100.)));
        assert_eq!(s.key_scroll(false, KeyMove::Page(1.)), Some((2, 200.)));
        assert_eq!(s.key_scroll(false, KeyMove::Line(40.)), None);
        assert_eq!(s.key_scroll(false, KeyMove::Line(-40.)), Some((2, 100.)));
        assert_eq!(s.key_scroll(false, KeyMove::Start), Some((2, 0.)));
        s.nodes.get_mut(&2).unwrap().wheel = Some(Wheel::command(0., 60.));
        assert_eq!(s.key_scroll(false, KeyMove::Line(40.)), Some((2, 100.)));
        let wheel = s.nodes[&2].wheel.unwrap();
        assert_eq!((wheel.sample(wheel.start).0, wheel.target), (0., 100.));
    }
    #[test]
    fn a_focusable_scroll_view_is_a_tab_stop_and_scrolls_itself() {
        let mut s = nested_scene();
        assert!(!s.can_focus(2));
        s.nodes.get_mut(&4).unwrap().data.tab_stop = 1;
        assert!(s.can_focus(4));
        assert_eq!(s.tab_target(false), Some(4));
        s.nodes.get_mut(&4).unwrap().focused = true;
        assert_eq!(s.key_scroll(true, KeyMove::End), None);
        assert_eq!(s.key_scroll(false, KeyMove::Line(40.)), Some((4, 20.)));
        assert_eq!(s.key_scroll(false, KeyMove::Line(40.)), Some((2, 40.)));
        assert_eq!(s.key_scroll(false, KeyMove::Line(-40.)), Some((4, 0.)));
        assert_eq!(s.tab_target(false), Some(6));
    }
}

#[cfg(feature = "runtime")]
mod runtime {
    use super::{Scene, key_move};
    use crate::scene::Input;

    use winit::keyboard::{Key, ModifiersState, NamedKey};

    #[repr(C)]
    struct Scroll {
        epoch: u64,
        generation: u64,
        tag: i32,
        x: f32,
        y: f32,
        width: f32,
        height: f32,
        content_width: f32,
        content_height: f32,
        phase: u32,
        velocity_x: f32,
        velocity_y: f32,
        target_x: f32,
        target_y: f32,
    }
    const _: () = assert!(
        size_of::<Scroll>() == 64
            && std::mem::offset_of!(Scroll, x) == 20
            && std::mem::offset_of!(Scroll, phase) == 44
    );
    unsafe extern "C" {
        fn fb_dispatch_scroll(event: *const Scroll) -> i32;
        fn fb_dispatch_input(input: *const Input) -> i32;
    }
    impl Scene {
        pub(crate) fn indicator_timer(
            &mut self,
            now: super::Instant,
            held: Option<i32>,
        ) -> (bool, Option<super::Instant>) {
            let mut next = None;
            let mut expired = false;
            for n in self.nodes.values_mut() {
                if held == Some(n.data.tag) {
                    continue;
                }
                if let Some(due) = n.indicator_until {
                    if due <= now {
                        n.indicator_until = None;
                        expired = true;
                    } else if next.is_none_or(|t| due < t) {
                        next = Some(due);
                    }
                }
            }
            (expired, next)
        }
        fn indicator(&self, tag: i32) -> Option<(skia_safe::Rect, f32)> {
            let n = &self.nodes[&tag];
            let l = n.data.layout;
            let horizontal = n.data.horizontal != 0;
            let extent = if horizontal { l.w } else { l.h };
            let limit = self.scroll_limit(tag);
            if limit <= 0. || extent <= 6. || n.data.indicator_rgba == 0 {
                return None;
            }
            let track = extent - 6.;
            let length = (track * extent / (extent + limit)).max(18.).min(track);
            let start = 3. + (track - length) * n.scroll / limit;
            let rect = if horizontal {
                skia_safe::Rect::from_xywh(start, l.h - 6., length, 4.)
            } else {
                skia_safe::Rect::from_xywh(l.w - 6., start, 4., length)
            };
            Some((rect, (track - length) / limit))
        }
        pub(crate) fn thumb_valid(&self, input: crate::scene::Input, horizontal: bool) -> bool {
            self.current(input) && self.pointer_path(input.tag) && {
                let n = &self.nodes[&input.tag];
                n.data.kind == 5
                    && n.data.scroll_disabled == 0
                    && n.data.pointer_events != 2
                    && (n.data.horizontal != 0) == horizontal
                    && self
                        .indicator(input.tag)
                        .is_some_and(|(_, scale)| scale > 0.)
            }
        }
        fn thumb_at(
            &self,
            mut tag: i32,
            x: f32,
            y: f32,
            track: bool,
        ) -> Option<(crate::scene::Input, bool, f32)> {
            let mut found = None;
            while tag != 1 {
                let n = &self.nodes[&tag];
                if n.data.kind == 5
                    && let Some((rect, _)) = self.indicator(tag)
                {
                    let input = self.input(tag, x, y)?;
                    let horizontal = n.data.horizontal != 0;
                    let (dx, dy) = n.axis(n.scroll);
                    let (px, py) = (input.local_x - dx, input.local_y - dy);
                    let (edge, fraction) = if horizontal {
                        (n.data.layout.h - py, (px - rect.left) / rect.width())
                    } else {
                        (n.data.layout.w - px, (py - rect.top) / rect.height())
                    };
                    if (0.0..=12.).contains(&edge)
                        && (track || (0.0..=1.).contains(&fraction))
                        && self.thumb_valid(input, horizontal)
                    {
                        found = Some((input, horizontal, fraction));
                    }
                }
                tag = n.parent?;
            }
            found
        }
        pub(crate) fn cursor_icon(&self, input: Input) -> Option<winit::window::CursorIcon> {
            use winit::window::CursorIcon::*;
            let mut tag = Some(input.tag);
            while let Some(id) = tag {
                let node = &self.nodes[&id];
                tag = node.parent;
                return Some(match node.data.cursor {
                    0 if node.data.selectable != 0
                        || node.data.kind == 6 && node.data.input_limit != 0 =>
                    {
                        Text
                    }
                    0 | 31 => continue,
                    1 => Alias,
                    2 => AllScroll,
                    3 => Cell,
                    4 => ColResize,
                    5 => ContextMenu,
                    6 => Copy,
                    7 => Crosshair,
                    8 => Default,
                    9 => EResize,
                    10 => EwResize,
                    11 => Grab,
                    12 => Grabbing,
                    13 => Help,
                    14 => Move,
                    15 => NeResize,
                    16 => NeswResize,
                    17 => NResize,
                    18 => NsResize,
                    19 => NwResize,
                    20 => NwseResize,
                    21 => NoDrop,
                    22 => return None,
                    23 => NotAllowed,
                    24 => Pointer,
                    25 => Progress,
                    26 => RowResize,
                    27 => SResize,
                    28 => SeResize,
                    29 => SwResize,
                    30 => Text,
                    32 => WResize,
                    33 => Wait,
                    34 => ZoomIn,
                    35 => ZoomOut,
                    _ => Default,
                });
            }
            Some(Default)
        }
        pub(crate) fn hover_track(&mut self, x: f32, y: f32) -> Option<i32> {
            let (input, _, _) = self.thumb_at(self.hit(x, y)?, x, y, true)?;
            self.nodes.get_mut(&input.tag)?.indicator_until =
                Some(super::Instant::now() + super::Duration::from_millis(650));
            Some(input.tag)
        }
        pub(crate) fn grab_thumb(
            &mut self,
            tag: i32,
            x: f32,
            y: f32,
        ) -> Option<(crate::scene::Input, bool, f32)> {
            let found = self.thumb_at(tag, x, y, false);
            let (input, _, _) = found?;
            let n = self.nodes.get_mut(&input.tag)?;
            n.indicator_until = Some(super::Instant::now() + super::Duration::from_millis(650));
            n.wheel = None;
            n.pending_offset = None;
            found
        }
        pub(crate) fn move_thumb(
            &mut self,
            (input, horizontal, grab): (crate::scene::Input, bool, f32),
            x: f32,
            y: f32,
        ) -> Option<()> {
            if !self.thumb_valid(input, horizontal) {
                return None;
            }
            let tag = input.tag;
            let p = self.input(tag, x, y)?;
            let (rect, scale) = self.indicator(tag)?;
            let limit = self.scroll_limit(tag);
            let n = self.nodes.get_mut(&tag)?;
            let start = if horizontal {
                p.local_x - grab * rect.width()
            } else {
                p.local_y - grab * rect.height()
            };
            let offset = (start - n.scroll - 3.) / scale;
            if !offset.is_finite() {
                return None;
            }
            n.scroll = offset.clamp(0., limit);
            n.wheel = None;
            n.pending_offset = None;
            Some(())
        }
        pub(in crate::scene) fn draw_indicator(&self, tag: i32, c: &skia_safe::Canvas) {
            let Some((rect, _)) = self.indicator(tag) else {
                return;
            };
            let n = &self.nodes[&tag];
            let mut paint = skia_safe::Paint::default();
            paint
                .set_anti_alias(true)
                .set_color(crate::scene::color(n.data.indicator_rgba));
            c.draw_round_rect(rect, 2., 2., &paint);
        }
        pub(crate) fn scroll_to(&mut self, cmd: crate::scene::ScrollCommand) -> bool {
            if self.epoch != cmd.epoch || !self.attached(cmd.tag) {
                return false;
            }
            let n = &self.nodes[&cmd.tag];
            if n.data.kind != 5 || n.data.generation != cmd.generation {
                return false;
            }
            let limit = self.scroll_limit(cmd.tag);
            if cmd.action == 2 {
                if limit <= 0. || n.data.indicator_rgba == 0 {
                    return false;
                }
                self.nodes.get_mut(&cmd.tag).unwrap().indicator_until =
                    Some(super::Instant::now() + super::Duration::from_millis(650));
                return true;
            }
            let target = if cmd.action == 1 {
                limit
            } else if n.data.horizontal != 0 {
                cmd.x
            } else {
                cmd.y
            }
            .clamp(0., limit);
            let n = self.nodes.get_mut(&cmd.tag).unwrap();
            n.pending_offset = None;
            n.wheel = None;
            if target == n.scroll {
                return false;
            }
            if cmd.animated != 0 {
                n.wheel = Some(super::Wheel::command(n.scroll, target));
            } else {
                n.scroll = target;
            }
            true
        }
        pub(crate) fn report_scroll(&mut self) -> Result<(), &'static str> {
            let changed: Vec<_> = self
                .nodes
                .iter()
                .filter_map(|(&tag, n)| {
                    (n.data.kind == 5
                        && (n.axis(n.scroll) != n.reported_scroll
                            || !n.scroll_events.is_empty()
                            || (n.wheel_drag
                                && n.wheel.is_none_or(|w| w.motion != super::Motion::Input))
                            || (n.momentum
                                && n.wheel.is_none_or(|w| w.motion != super::Motion::Coast)))
                        && self.attached(tag))
                    .then_some(tag)
                })
                .collect();
            for tag in changed {
                let (content_width, content_height) = self.content_size(tag);
                let n = self.nodes.get_mut(&tag).unwrap();
                let send = |phase: u32,
                            offset: f32,
                            velocity: f32,
                            target: f32|
                 -> Result<(), &'static str> {
                    let (x, y) = n.axis(offset);
                    let (velocity_x, velocity_y) = n.axis(velocity);
                    let (target_x, target_y) = n.axis(target);
                    let event = Scroll {
                        phase,
                        velocity_x,
                        velocity_y,
                        target_x,
                        target_y,
                        epoch: self.epoch,
                        generation: n.data.generation,
                        tag,
                        x,
                        y,
                        width: n.data.layout.w,
                        height: n.data.layout.h,
                        content_width,
                        content_height,
                    };
                    if unsafe { fb_dispatch_scroll(&event) } != 0 {
                        return Err("Scroll queue closed");
                    }
                    Ok(())
                };
                let mut reported = n.reported_scroll;
                let mut momentum = n.momentum;
                for &event in &n.scroll_events {
                    match event {
                        super::ScrollPhase::AnimationEnd(offset) => {
                            if reported != n.axis(offset) {
                                send(0, offset, 0., offset)?;
                                reported = n.axis(offset);
                            }
                            send(4, offset, 0., offset)?;
                        }
                        super::ScrollPhase::Begin(offset) => {
                            if momentum {
                                send(4, offset, 0., offset)?;
                                momentum = false;
                            }
                            send(1, offset, 0., offset)?;
                        }
                        super::ScrollPhase::End {
                            offset,
                            velocity,
                            target,
                        } => {
                            if reported != n.axis(offset) {
                                send(0, offset, 0., offset)?;
                                reported = n.axis(offset);
                            }
                            send(2, offset, velocity, target)?;
                            if offset != target {
                                send(3, offset, 0., target)?;
                                momentum = true;
                            }
                        }
                    }
                }
                if reported != n.axis(n.scroll) {
                    send(0, n.scroll, 0., n.scroll)?;
                }
                if momentum && n.wheel.is_none_or(|w| w.motion != super::Motion::Coast) {
                    send(4, n.scroll, 0., n.scroll)?;
                    momentum = false;
                }
                if n.wheel_drag && n.wheel.is_none_or(|w| w.motion != super::Motion::Input) {
                    send(2, n.scroll, 0., n.scroll)?;
                    n.wheel_drag = false;
                }
                n.momentum = momentum;
                n.scroll_events.clear();
                n.reported_scroll = n.axis(n.scroll);
                if n.data.indicator_rgba != 0 {
                    n.indicator_until =
                        Some(super::Instant::now() + super::Duration::from_millis(650));
                }
            }
            Ok(())
        }
        pub(in crate::scene) fn view_event(
            &self,
            tag: i32,
            phase: u32,
        ) -> Result<(), &'static str> {
            let input = self.target_event(tag, phase);
            if unsafe { fb_dispatch_input(&input) } != 0 {
                return Err("Keyboard event queue closed");
            }
            Ok(())
        }
        pub(in crate::scene) fn notify_focus(
            &self,
            tag: i32,
            active: bool,
        ) -> Result<(), &'static str> {
            if self.nodes[&tag].data.kind == 6 {
                self.notify_edit(tag, if active { 1 } else { 4 })
            } else {
                self.view_event(tag, if active { 4 } else { 5 })
            }
        }
        pub(crate) fn navigate(
            &mut self,
            key: &Key,
            mods: ModifiersState,
            repeat: bool,
            dragging: bool,
        ) -> Result<bool, &'static str> {
            if mods.control_key() || mods.alt_key() || mods.super_key() || self.composing() {
                return Ok(false);
            }
            if *key == NamedKey::Tab {
                if !repeat {
                    let target = self.tab_target(mods.shift_key());
                    self.report_scroll()?;
                    self.set_focus(target)?;
                }
                return Ok(true);
            }
            if matches!(key, Key::Named(NamedKey::Enter | NamedKey::Space))
                && let Some((&tag, _)) = self
                    .nodes
                    .iter()
                    .find(|(_, n)| n.focused && n.data.kind == 1)
            {
                if !repeat {
                    self.view_event(tag, 6)?;
                }
                return Ok(true);
            }
            Ok(match key_move(key) {
                Some((horizontal, m))
                    if !dragging && !mods.shift_key() && self.active().is_none() =>
                {
                    self.key_scroll(horizontal, m).is_some()
                }
                _ => false,
            })
        }
    }
}
