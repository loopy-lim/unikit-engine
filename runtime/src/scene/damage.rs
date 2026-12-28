use super::Scene;
use skia_safe::{IRect, Matrix, Rect};
use std::collections::HashMap;

#[derive(PartialEq)]
struct Stamp {
    revision: u64,
    parent: Option<i32>,
    index: usize,
    scroll: f32,
    pull: f32,
    refreshing: bool,
    focus: bool,
    #[cfg(feature = "runtime")]
    selection: Option<(usize, usize)>,
    indicator: Option<(f32, f32)>,
    image: Option<u32>,
}

#[derive(Default)]
pub(crate) struct Damage {
    output: Option<(u64, IRect, f32)>,
    previous: HashMap<i32, (Stamp, Rect)>,
    current: HashMap<i32, (Stamp, Rect)>,
    dirty: Rect,
    indivisible: Vec<Rect>,
    translucent: bool,
}

impl Damage {
    fn track(
        &mut self,
        scene: &Scene,
        tag: i32,
        index: usize,
        parent: &Matrix,
        clip: Rect,
    ) -> Rect {
        let node = &scene.nodes[&tag];
        if node.data.screen_hidden != 0 {
            return Rect::new_empty();
        }
        let layout = node.data.layout;
        let mut transform = Matrix::concat(parent, &node.matrix());
        let local = Rect::from_wh(layout.w, layout.h);
        let mut bounds = transform.map_rect(local).0;
        if let Some(filter) = node.filter.as_ref().filter(|f| f.shadow) {
            if filter.image.can_compute_fast_bounds() {
                bounds.join(
                    transform
                        .map_rect(filter.image.compute_fast_bounds(local))
                        .0,
                );
            } else {
                bounds = clip;
            }
        }
        if let Some(effects) = &node.effects {
            effects.expand_bounds(&mut bounds, local, &transform);
        }
        if !bounds.is_finite() {
            self.dirty.join(clip);
            return clip;
        }
        bounds.outset((2., 2.));
        if !bounds.intersect(clip) {
            bounds = Rect::new_empty();
        }
        if !bounds.is_empty()
            && (node.data.style.radius > 0.
                || node.data.corners != [0.; 3]
                || node.filter.is_some()
                || node.effects.is_some()
                || node.data.kind == 12)
        {
            self.indivisible.push(bounds);
        }
        let child_clip = if node.data.kind == 13 {
            clip
        } else if matches!(node.data.kind, 5 | 12) || node.data.style.clip == 1 {
            bounds
        } else {
            clip
        };
        if matches!(node.data.kind, 2 | 13 | 14) {
            bounds = child_clip;
        }
        transform.pre_translate(node.axis(-node.scroll));
        for (child_index, &child) in node.children.iter().enumerate() {
            bounds.join(self.track(scene, child, child_index, &transform, child_clip));
        }
        if node.data.kind != 3
            && node.data.opacity > 0.
            && node.data.opacity < 1.
            && !bounds.is_empty()
        {
            self.translucent = true;
        }
        let state = Stamp {
            revision: node.paint_revision,
            parent: node.parent,
            index,
            scroll: node.scroll,
            pull: node.pull,
            refreshing: node.refreshing,
            focus: node.focused,
            #[cfg(feature = "runtime")]
            selection: node.selection,
            indicator: node.indicator_until.map(|_| scene.content_size(tag)),
            image: node.image.as_ref().map(|r| r.pixels.unique_id()),
        };
        match self.previous.remove(&tag) {
            Some((previous, _)) if previous == state => (),
            Some((_, old)) => {
                self.dirty.join(old);
                self.dirty.join(bounds);
            }
            None => self.dirty.join(bounds),
        }
        if scene.spinner_active(tag)
            || (node.data.kind == 6 && (node.focused || node.data.input_flags & 1 != 0))
        {
            self.dirty.join(bounds);
        }
        self.current.insert(tag, (state, bounds));
        bounds
    }

    pub(crate) fn frame(&mut self, scene: &Scene, full: IRect, scale: f32, gpu: bool) -> IRect {
        #[cfg(feature = "runtime")]
        if scene.top_modal().is_some() || scene.has_menu() || scene.has_alert() {
            self.output = None;
            return full;
        }
        let output = (scene.epoch, full, scale);
        let screen = Rect::from_wh(full.width() as f32, full.height() as f32);
        self.dirty = Rect::new_empty();
        self.indivisible.clear();
        self.translucent = false;
        self.track(scene, 1, 0, &Matrix::scale((scale, scale)), screen);
        for (_, (_, old)) in self.previous.drain() {
            self.dirty.join(old);
        }
        std::mem::swap(&mut self.previous, &mut self.current);
        if self.output.replace(output) != Some(output)
            || self.dirty.is_empty()
            || (gpu && self.translucent)
        {
            return full;
        }
        let mut rect = self.dirty;
        for pass in 0..=4 {
            let before = rect;
            for &bounds in &self.indivisible {
                if rect.intersects(bounds) {
                    rect.join(bounds);
                }
            }
            if rect == before {
                break;
            }
            if pass == 4 {
                return full;
            }
        }
        let region = IRect::new(
            rect.left.floor() as i32,
            rect.top.floor() as i32,
            rect.right.ceil() as i32,
            rect.bottom.ceil() as i32,
        );
        IRect::intersect(&region, &full).unwrap_or(full)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::Node;

    #[test]
    fn indicator_tracks_narrow_contents_even_with_hidden_translucent_sibling() {
        let mut scene = Scene::new(1);
        let mut scroll = Node::default();
        scroll.data.kind = 5;
        scroll.data.affine = [1., 0., 0., 1., 0., 0.];
        scroll.data.layout.w = 400.;
        scroll.data.layout.h = 200.;
        scroll.indicator_until = Some(std::time::Instant::now());
        let mut child = scroll.clone();
        child.data.kind = 1;
        child.data.layout.w = 100.;
        child.data.layout.h = 400.;
        child.indicator_until = None;
        let mut hidden = child.clone();
        hidden.data.screen_hidden = 1;
        hidden.data.opacity = 0.5;
        scroll.children.push(3);
        scene.nodes.get_mut(&1).unwrap().children = vec![2, 4];
        scene.nodes.extend([(2, scroll), (3, child), (4, hidden)]);
        let mut damage = Damage::default();
        let full = IRect::from_wh(800, 600);
        assert_eq!(damage.frame(&scene, full, 1., true), full);
        let content = scene.nodes.get_mut(&3).unwrap();
        content.data.layout.h = 800.;
        content.paint_revision = 1;
        let changed = damage.frame(&scene, full, 1., true);
        assert!(changed.right >= 400 && changed.bottom >= 200 && changed != full);
    }
}
