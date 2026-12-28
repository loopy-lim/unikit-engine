use super::{Canvas, Color, Input, Node, Paint, Paragraph, Scene, editor};
use skia_safe::textlayout::{RectHeightStyle, RectWidthStyle};
use winit::keyboard::{Key, ModifiersState, NamedKey};

impl Node {
    pub(super) fn draw_selection(&self, c: &Canvas, paragraph: &Paragraph) {
        let Some((a, b)) = self.selection.filter(|(a, b)| a != b) else {
            return;
        };
        let units = |i| self.text[..i].encode_utf16().count();
        let range = units(a.min(b))..units(a.max(b));
        let mut paint = Paint::default();
        paint.set_color(Color::from_argb(100, 65, 145, 255));
        c.save();
        c.translate((self.data.style.content_x, self.data.style.content_y));
        for b in paragraph.get_rects_for_range(range, RectHeightStyle::Max, RectWidthStyle::Tight) {
            c.draw_rect(b.rect, &paint);
        }
        c.restore();
    }
}

impl Scene {
    pub(crate) fn clear_selection(&mut self, except: Option<i32>) -> bool {
        let mut changed = false;
        for (&tag, node) in &mut self.nodes {
            if Some(tag) != except {
                changed |= node.selection.take().is_some();
            }
        }
        changed
    }

    pub(super) fn prune_selection(&mut self) {
        if self.nodes.iter().any(|(&tag, n)| {
            n.selection.is_some() && (n.data.pointer_events == 2 || !self.pointer_path(tag))
        }) {
            self.clear_selection(None);
        }
    }

    pub(super) fn select_paragraph(&mut self, input: Input, extend: bool, pressing: bool) -> bool {
        let n = self.nodes.get_mut(&input.tag).unwrap();
        if !pressing && n.selection.is_none() {
            return false;
        }
        let style = n.data.style;
        let point = (
            input.local_x - style.content_x,
            input.local_y - style.content_y,
        );
        let index = n
            .paragraph()
            .get_glyph_position_at_coordinate(point)
            .position
            .max(0);
        let head = editor::byte_at(&n.text, index as usize);
        let anchor = n.selection.filter(|_| extend).map_or(head, |(a, _)| a);
        n.selection.replace((anchor, head)) != Some((anchor, head))
    }

    pub(crate) fn selection_key(
        &mut self,
        key: &Key,
        mods: ModifiersState,
        clipboard: &mut Option<arboard::Clipboard>,
    ) -> Option<bool> {
        if self.active().is_some() || self.has_menu() {
            return None;
        }
        let (&tag, (a, b)) = self
            .nodes
            .iter()
            .find_map(|(tag, n)| n.selection.map(|s| (tag, s)))?;
        if !self.pointer_path(tag) || self.nodes[&tag].data.pointer_events == 2 {
            return None;
        }
        let n = self.nodes.get_mut(&tag)?;
        if mods.is_empty() && key == &Key::Named(NamedKey::Escape) && a != b {
            n.selection = None;
            return Some(true);
        }
        if mods != ModifiersState::CONTROL {
            return None;
        }
        let Key::Character(key) = key else {
            return None;
        };
        if key.eq_ignore_ascii_case("a") {
            n.selection = Some((0, n.text.len()));
            return Some((a, b) != (0, n.text.len()));
        }
        if key.eq_ignore_ascii_case("c") && a != b {
            let text = &n.text[a.min(b)..a.max(b)];
            if text.len() <= editor::MAX_INPUT_BYTES && !text.contains('\0') {
                if clipboard.is_none() {
                    *clipboard = arboard::Clipboard::new().ok();
                }
                clipboard.as_mut()?.set_text(text).ok()?;
                return Some(false);
            }
        }
        None
    }
}
