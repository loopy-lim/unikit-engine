use super::action::{Action, step_selection};
use super::{Canvas, Color, Paint, RRect, Rect, Scene, Style, color, styled_paragraph};
use accesskit::{ActionRequest, NodeId, Role, TreeUpdate};
use std::sync::{
    Arc,
    atomic::{AtomicU64, Ordering},
};
use winit::keyboard::{Key, ModifiersState, NamedKey};

const MODAL_KIND: u32 = 9;
const MENU_KIND: u32 = 10;

const OVERLAY_ACTIVE_BIT: u32 = 1;
const MODAL_TRANSPARENT_BIT: u32 = 2;

const PHASE_SHOW: u32 = 1;
const PHASE_REQUEST_CLOSE: u32 = 2;
const PHASE_DISMISS: u32 = 3;
const PHASE_PRESS: u32 = 4;
const PHASE_CANCEL: u32 = 5;

const MENU_PAD_X: f32 = 12.;
const MENU_PAD_Y: f32 = 6.;
const MENU_ROW_H: f32 = 30.;
const MENU_MIN_W: f32 = 160.;
const MENU_MAX_W: f32 = 320.;
const MENU_RADIUS: f32 = 8.;
const MENU_MARGIN: f32 = 4.;
const MENU_FONT_SIZE: f32 = 14.;
const BACK_SLOT: usize = 128;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct FocusRef {
    pub(super) tag: i32,
    action_id: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ModalEntry {
    tag: i32,
    generation: u64,
    saved_focus: Option<FocusRef>,
    shown: bool,
}

#[derive(Clone, Debug)]
struct OpenMenu {
    access_id: u64,
    actions: Arc<[Action]>,
    path: Vec<u8>,
    tag: i32,
    action_id: u32,
    anchor: (f32, f32),
    level_click: Option<(std::time::Instant, f32, f32)>,
    selected: Option<usize>,
    first: usize,
    owner_modal: Option<i32>,
}

impl OpenMenu {
    fn parent(&self) -> Option<&Action> {
        let mut actions = self.actions.as_ref();
        let mut parent = None;
        for &index in &self.path {
            let action = &actions[index as usize];
            actions = &action.children;
            parent = Some(action);
        }
        parent
    }

    fn items(&self) -> &[Action] {
        self.parent().map_or(&self.actions, |a| &a.children)
    }

    fn back(&mut self) -> bool {
        let Some(index) = self.path.pop() else {
            return false;
        };
        self.access_id = popup_id();
        self.selected = Some(index as usize);
        self.first = 0;
        true
    }
}

#[derive(Clone, Default)]
pub(super) struct Overlay {
    modals: Vec<ModalEntry>,
    menu: Option<OpenMenu>,
}

struct MenuLayout {
    rect: Rect,
    back: Option<Rect>,
    list: Rect,
    rows: std::ops::Range<usize>,
}

fn inside(r: Rect, x: f32, y: f32) -> bool {
    x >= r.left && x < r.right && y >= r.top && y < r.bottom
}

impl MenuLayout {
    fn row(&self, index: usize) -> Rect {
        let top = self.list.top + (index as f32 - self.rows.start as f32) * MENU_ROW_H;
        Rect::from_xywh(self.list.left, top, self.list.width(), MENU_ROW_H)
    }

    fn row_at(&self, x: f32, y: f32) -> Option<usize> {
        if !inside(self.list, x, y) {
            return None;
        }
        let index = self.rows.start + ((y - self.list.top) / MENU_ROW_H) as usize;
        self.rows.contains(&index).then_some(index)
    }
}

pub(super) fn popup_id() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(1 << 63);
    NEXT.fetch_add(256, Ordering::Relaxed)
}

impl Scene {
    fn choose_menu_item(&mut self, index: usize, open_only: bool) -> Result<(), &'static str> {
        let Some(menu) = self.overlay.menu.as_mut() else {
            return Ok(());
        };
        let Some(item) = menu.items().get(index).filter(|item| !item.disabled) else {
            return Ok(());
        };
        if !item.children.is_empty() {
            menu.selected = item.children.iter().position(|a| !a.disabled);
            menu.path.push(index as u8);
            menu.first = 0;
            menu.access_id = popup_id();
        } else if !open_only {
            let menu = self.overlay.menu.take().unwrap();
            let revision = self.nodes[&menu.tag].paint_revision.to_ne_bytes();
            let mut data = [0; 11];
            let end = revision.len() + menu.path.len();
            data[..revision.len()].copy_from_slice(&revision);
            data[revision.len()..end].copy_from_slice(&menu.path);
            self.target_event(menu.tag, PHASE_PRESS).component(
                PHASE_PRESS,
                index as i32,
                &data[..end],
            )?;
        }
        Ok(())
    }

    fn overlay_event(&self, tag: i32, phase: u32, index: i32) -> Result<(), &'static str> {
        self.target_event(tag, phase).component(phase, index, &[])
    }

    pub(crate) fn top_modal(&self) -> Option<i32> {
        self.overlay.modals.last().map(|entry| entry.tag)
    }

    pub(crate) fn has_menu(&self) -> bool {
        self.overlay.menu.is_some()
    }

    pub(super) fn modal_owner(&self, mut tag: i32) -> Option<i32> {
        while tag != 1 {
            let node = self.nodes.get(&tag)?;
            if node.data.kind == MODAL_KIND {
                return Some(tag);
            }
            tag = node.parent?;
        }
        None
    }

    pub(crate) fn in_active_overlay(&self, tag: i32) -> bool {
        if tag == 1 {
            return self.top_modal().is_none();
        }
        let Some(node) = self.nodes.get(&tag) else {
            return false;
        };
        if node.data.kind == MODAL_KIND {
            return false;
        }
        self.modal_owner(tag) == self.top_modal()
    }

    pub(super) fn overlay_hit(&self, x: f32, y: f32) -> Option<Option<i32>> {
        if self.has_alert() || self.overlay.menu.is_some() {
            return Some(None);
        }
        let top = self.top_modal()?;
        let l = self.nodes.get(&top)?.data.layout;
        Some(self.visit(top, None, Some((x + l.x, y + l.y))))
    }

    pub(super) fn draw_overlays(&self, c: &Canvas) {
        for entry in &self.overlay.modals {
            let Some(node) = self.nodes.get(&entry.tag) else {
                continue;
            };
            let l = node.data.layout;
            c.save();
            c.translate((-l.x, -l.y));
            if node.data.overlay_flags & MODAL_TRANSPARENT_BIT == 0
                && node.data.style.background == 0
            {
                let mut fill = Paint::default();
                fill.set_color(Color::WHITE);
                c.draw_rect(Rect::from_xywh(l.x, l.y, l.w, l.h), &fill);
            }
            self.visit(entry.tag, Some(c), None);
            c.restore();
        }
        if let Some(menu) = &self.overlay.menu {
            self.draw_menu(menu, c);
        }
        self.draw_alert(c);
    }

    pub(super) fn reconcile_overlays(
        &mut self,
        previous_focus: Option<FocusRef>,
    ) -> Result<(), &'static str> {
        let visible_modals = self.collect_visible_modals();
        let old_top = self.overlay.modals.last().map(|m| (m.tag, m.generation));

        let mut kept = Vec::with_capacity(self.overlay.modals.len());
        let mut removed = Vec::new();
        let mut to_dismiss = Vec::new();
        for entry in std::mem::take(&mut self.overlay.modals) {
            let still_active = visible_modals.contains(&entry.tag)
                && self
                    .nodes
                    .get(&entry.tag)
                    .is_some_and(|n| n.data.generation == entry.generation);
            if still_active {
                kept.push(entry);
            } else {
                if self.nodes.get(&entry.tag).is_some_and(|n| {
                    n.data.kind == MODAL_KIND
                        && n.data.generation == entry.generation
                        && n.data.overlay_flags & OVERLAY_ACTIVE_BIT == 0
                }) && self.ancestors_unhidden(entry.tag)
                {
                    to_dismiss.push(entry.tag);
                }
                removed.push(entry);
            }
        }

        let mut saved_slot = self.focused_ref().or(previous_focus);

        for tag in visible_modals {
            if kept.iter().any(|entry| entry.tag == tag) {
                continue;
            }
            let generation = self.nodes[&tag].data.generation;
            kept.push(ModalEntry {
                tag,
                generation,
                saved_focus: saved_slot.take(),
                shown: false,
            });
        }
        self.overlay.modals = kept;
        self.prune_selection();
        let new_top = self.overlay.modals.last().map(|m| (m.tag, m.generation));

        if let Some(menu) = &self.overlay.menu
            && !self.menu_valid(menu)
        {
            let old = self.overlay.menu.take().unwrap();
            if self
                .nodes
                .get(&old.tag)
                .is_some_and(|n| n.data.kind == MENU_KIND && n.action_id == old.action_id)
            {
                self.overlay_event(old.tag, PHASE_CANCEL, -1)?;
            }
        }
        if let Some(focused) = self.focused_tag()
            && !self.in_active_overlay(focused)
        {
            self.set_focus(None)?;
        }
        if new_top != old_top {
            let top_was_popped = old_top.is_some_and(|(tag, generation)| {
                removed
                    .iter()
                    .any(|entry| entry.tag == tag && entry.generation == generation)
            });
            if top_was_popped && self.focused_tag().is_none() {
                for entry in removed.iter().rev() {
                    let Some(target) = entry.saved_focus else {
                        continue;
                    };
                    if self
                        .nodes
                        .get(&target.tag)
                        .is_some_and(|n| n.action_id == target.action_id)
                        && self.can_focus(target.tag)
                    {
                        let _ = self.reveal_target(target.tag);
                        self.report_scroll()?;
                        self.set_focus(Some(target.tag))?;
                        break;
                    }
                }
            }
            if new_top.is_some() && self.focused_tag().is_none() {
                let target = self.tab_target(false);
                self.report_scroll()?;
                self.set_focus(target)?;
            }
        }

        for tag in to_dismiss {
            self.overlay_event(tag, PHASE_DISMISS, -1)?;
        }
        let mut to_show = Vec::new();
        for entry in &mut self.overlay.modals {
            if !entry.shown {
                entry.shown = true;
                to_show.push(entry.tag);
            }
        }
        for tag in to_show {
            self.overlay_event(tag, PHASE_SHOW, -1)?;
        }
        Ok(())
    }

    fn open_menu(&mut self, tag: i32, anchor: (f32, f32), keyboard: bool) {
        let node = &self.nodes[&tag];
        let selected = if keyboard {
            node.actions.iter().position(|a| !a.disabled)
        } else {
            None
        };
        self.overlay.menu = Some(OpenMenu {
            access_id: popup_id(),
            tag,
            action_id: node.action_id,
            actions: node.actions.clone(),
            path: Vec::new(),
            anchor,
            level_click: None,
            selected,
            first: 0,
            owner_modal: self.top_modal(),
        });
    }

    pub(super) fn access_menu(
        &self,
        root: &mut accesskit::Node,
        matrix: &skia_safe::Matrix,
        update: &mut TreeUpdate,
    ) -> bool {
        let Some(menu) = &self.overlay.menu else {
            return false;
        };
        let layout = self.menu_layout(menu);
        let bounds = |rect| {
            let r = matrix.map_rect(rect).0;
            accesskit::Rect::new(r.left.into(), r.top.into(), r.right.into(), r.bottom.into())
        };
        let id = NodeId(menu.access_id);
        let mut popup = accesskit::Node::new(Role::Menu);
        popup.set_bounds(bounds(layout.rect));
        popup.set_clips_children();
        root.push_child(id);
        update.focus = id;
        if let (Some(parent), Some(area)) = (menu.parent(), layout.back) {
            popup.set_label(parent.title.clone());
            let back_id = NodeId(menu.access_id + 1 + BACK_SLOT as u64);
            let mut back = accesskit::Node::new(Role::MenuItem);
            back.set_label(format!("Back: {}", parent.title));
            back.set_bounds(bounds(area));
            back.add_action(accesskit::Action::Click);
            popup.push_child(back_id);
            update.nodes.push((back_id, back));
        }
        let items = menu.items();
        let scrolling = layout.rows.len() < items.len();
        let mut list = accesskit::Node::new(Role::ScrollView);
        if scrolling {
            list.set_clips_children();
            list.set_bounds(bounds(layout.list));
            list.set_scroll_y(layout.rows.start as f64 * f64::from(MENU_ROW_H));
            list.set_scroll_y_min(0.);
            list.set_scroll_y_max((items.len() - layout.rows.len()) as f64 * f64::from(MENU_ROW_H));
        }
        for (i, action) in items.iter().enumerate() {
            let item_id = NodeId(menu.access_id + 1 + i as u64);
            let mut item = accesskit::Node::new(Role::MenuItem);
            item.set_label(action.title.clone());
            item.set_bounds(bounds(layout.row(i)));
            if action.disabled {
                item.set_disabled();
            } else {
                item.add_action(accesskit::Action::Click);
                item.add_action(accesskit::Action::Focus);
            }
            if !action.children.is_empty() {
                item.set_has_popup(accesskit::HasPopup::Menu);
            }
            item.set_selected(menu.selected == Some(i));
            if menu.selected == Some(i) {
                update.focus = item_id;
            }
            if scrolling {
                item.add_action(accesskit::Action::ScrollIntoView);
                list.push_child(item_id);
            } else {
                popup.push_child(item_id);
            }
            update.nodes.push((item_id, item));
        }
        if scrolling {
            let list_id = NodeId(menu.access_id + 2 + BACK_SLOT as u64);
            popup.push_child(list_id);
            update.nodes.push((list_id, list));
        }
        update.nodes.push((id, popup));
        true
    }

    pub(super) fn access_menu_action(
        &mut self,
        request: ActionRequest,
    ) -> Result<bool, &'static str> {
        let Some(menu) = &self.overlay.menu else {
            return Ok(false);
        };
        let Some(index) = request
            .target_node
            .0
            .checked_sub(menu.access_id + 1)
            .map(|n| n as usize)
        else {
            return Ok(false);
        };
        if !self.menu_valid(menu) {
            return Ok(false);
        }
        if index == BACK_SLOT && request.action == accesskit::Action::Click {
            return Ok(self.overlay.menu.as_mut().unwrap().back());
        }
        let Some(item) = menu.items().get(index) else {
            return Ok(false);
        };
        let rows = self.menu_rows(menu);
        match request.action {
            accesskit::Action::ScrollIntoView => {
                if !rows.contains(&index) {
                    let active = self.overlay.menu.as_mut().unwrap();
                    active.first = rows
                        .start
                        .min(index)
                        .max((index + 1).saturating_sub(rows.len()));
                    active.selected = None;
                }
            }
            _ if item.disabled => return Ok(false),
            accesskit::Action::Click if rows.contains(&index) => {
                self.choose_menu_item(index, false)?
            }
            accesskit::Action::Focus | accesskit::Action::Click => {
                let active = self.overlay.menu.as_mut().unwrap();
                active.selected = Some(index);
                active.first = rows.start;
            }
            _ => return Ok(false),
        }
        Ok(true)
    }

    pub(crate) fn overlay_key(
        &mut self,
        key: &Key,
        mods: ModifiersState,
        repeat: bool,
    ) -> Result<bool, &'static str> {
        if let Some(menu) = self.overlay.menu.clone() {
            if !self.menu_valid(&menu) {
                self.overlay.menu = None;
                return Ok(true);
            }
            let no_mods = !mods.control_key() && !mods.alt_key() && !mods.super_key();
            if no_mods {
                match key {
                    Key::Named(NamedKey::Escape | NamedKey::ArrowLeft) => {
                        if !repeat
                            && !self.overlay.menu.as_mut().unwrap().back()
                            && *key == NamedKey::Escape
                        {
                            self.dismiss_menu()?;
                        }
                        return Ok(true);
                    }
                    Key::Named(
                        k @ (NamedKey::ArrowDown
                        | NamedKey::ArrowUp
                        | NamedKey::Home
                        | NamedKey::End),
                    ) => {
                        let current = matches!(k, NamedKey::ArrowDown | NamedKey::ArrowUp)
                            .then_some(menu.selected)
                            .flatten();
                        let forward = matches!(k, NamedKey::ArrowDown | NamedKey::Home);
                        let next = step_selection(menu.items(), current, forward);
                        let first = self.menu_rows(&menu).start;
                        if let Some(active) = &mut self.overlay.menu {
                            active.selected = next;
                            active.first = first;
                        }
                        return Ok(true);
                    }
                    Key::Named(NamedKey::Enter | NamedKey::Space | NamedKey::ArrowRight) => {
                        if !repeat && let Some(idx) = menu.selected {
                            self.choose_menu_item(idx, *key == NamedKey::ArrowRight)?;
                        }
                        return Ok(true);
                    }
                    _ => {}
                }
            }
            return Ok(true);
        }

        if repeat || self.composing() {
            return Ok(false);
        }
        let is_menu_key = !mods.control_key()
            && !mods.alt_key()
            && !mods.super_key()
            && (*key == NamedKey::ContextMenu && !mods.shift_key()
                || *key == NamedKey::F10 && mods.shift_key());
        if is_menu_key {
            let Some(focused) = self.focused_tag() else {
                return Ok(false);
            };
            let Some(menu_tag) = self.find_context_menu(focused) else {
                return Ok(false);
            };
            let rect = self.node_screen_rect(focused).unwrap_or_default();
            self.open_menu(menu_tag, (rect.left, rect.bottom), true);
            return Ok(true);
        }

        if mods.is_empty()
            && *key == NamedKey::Escape
            && let Some(modal) = self.top_modal()
        {
            self.overlay_event(modal, PHASE_REQUEST_CLOSE, -1)?;
            return Ok(true);
        }
        Ok(false)
    }

    pub(crate) fn overlay_context_menu(&mut self, x: f32, y: f32) -> Result<bool, &'static str> {
        if self.composing() {
            return Ok(false);
        }
        let changed = self.dismiss_menu()?;
        let Some(hit) = self.hit(x, y) else {
            return Ok(changed);
        };
        let Some(menu_tag) = self.find_context_menu(hit) else {
            return Ok(changed);
        };
        self.open_menu(menu_tag, (x, y), false);
        Ok(true)
    }

    pub(crate) fn overlay_pointer_move(&mut self, x: f32, y: f32) -> bool {
        let Some(menu) = self.overlay.menu.clone() else {
            return false;
        };
        if !self.menu_valid(&menu) {
            self.overlay.menu = None;
            return true;
        }
        let layout = self.menu_layout(&menu);
        let next = layout.row_at(x, y).filter(|&i| !menu.items()[i].disabled);
        if next != menu.selected
            && let Some(active) = &mut self.overlay.menu
        {
            active.first = layout.rows.start;
            active.selected = next;
            return true;
        }
        false
    }

    pub(crate) fn overlay_pointer_press(&mut self, x: f32, y: f32) -> Result<bool, &'static str> {
        let Some(menu) = self.overlay.menu.clone() else {
            return Ok(false);
        };
        if !self.menu_valid(&menu) {
            self.overlay.menu = None;
            return Ok(true);
        }
        if let Some((time, px, py)) = menu.level_click
            && time.elapsed() < std::time::Duration::from_millis(350)
            && (x - px).hypot(y - py) <= 5.
        {
            return Ok(true);
        }
        let layout = self.menu_layout(&menu);
        if inside(layout.rect, x, y) {
            if let Some(index) = layout.row_at(x, y) {
                self.choose_menu_item(index, false)?;
            } else if layout.back.is_some_and(|r| inside(r, x, y)) {
                self.overlay.menu.as_mut().unwrap().back();
            }
            if let Some(active) = &mut self.overlay.menu
                && active.access_id != menu.access_id
            {
                active.level_click = Some((std::time::Instant::now(), x, y));
            }
            return Ok(true);
        }
        self.overlay.menu = None;
        self.overlay_event(menu.tag, PHASE_CANCEL, -1)?;
        Ok(true)
    }

    pub(crate) fn dismiss_menu(&mut self) -> Result<bool, &'static str> {
        let Some(menu) = self.overlay.menu.take() else {
            return Ok(false);
        };
        if self.menu_valid(&menu) {
            self.overlay_event(menu.tag, PHASE_CANCEL, -1)?;
        }
        Ok(true)
    }

    fn focused_tag(&self) -> Option<i32> {
        self.nodes
            .iter()
            .find_map(|(&tag, n)| n.focused.then_some(tag))
    }

    pub(super) fn focused_ref(&self) -> Option<FocusRef> {
        self.nodes.iter().find_map(|(&tag, n)| {
            n.focused.then_some(FocusRef {
                tag,
                action_id: n.action_id,
            })
        })
    }

    fn ancestors_unhidden(&self, mut tag: i32) -> bool {
        while tag != 1 {
            let Some(node) = self.nodes.get(&tag) else {
                return false;
            };
            if node.data.screen_hidden != 0 {
                return false;
            }
            let Some(parent) = node.parent else {
                return false;
            };
            tag = parent;
        }
        true
    }

    fn collect_visible_modals(&self) -> Vec<i32> {
        let mut result = Vec::new();
        let mut stack = vec![1];
        while let Some(tag) = stack.pop() {
            let Some(node) = self.nodes.get(&tag) else {
                continue;
            };
            if node.data.screen_hidden != 0 {
                continue;
            }
            if node.data.kind == MODAL_KIND {
                if node.data.overlay_flags & OVERLAY_ACTIVE_BIT == 0 {
                    continue;
                }
                result.push(tag);
            }
            stack.extend(node.children.iter().rev().copied());
        }
        result
    }

    fn find_context_menu(&self, start: i32) -> Option<i32> {
        let mut current = Some(start);
        while let Some(tag) = current {
            if tag == 1 {
                break;
            }
            let node = self.nodes.get(&tag)?;
            if node.data.kind == MODAL_KIND {
                break;
            }
            if node.data.kind == MENU_KIND {
                let enabled = node.data.overlay_flags & OVERLAY_ACTIVE_BIT != 0;
                return (enabled
                    && !node.actions.is_empty()
                    && self.in_active_overlay(tag)
                    && self.pointer_path(tag))
                .then_some(tag);
            }
            current = node.parent;
        }
        None
    }

    fn menu_valid(&self, menu: &OpenMenu) -> bool {
        self.top_modal() == menu.owner_modal
            && self.nodes.get(&menu.tag).is_some_and(|n| {
                n.data.kind == MENU_KIND
                    && n.action_id == menu.action_id
                    && n.data.overlay_flags & OVERLAY_ACTIVE_BIT != 0
                    && n.actions == menu.actions
            })
            && self.ancestors_unhidden(menu.tag)
            && self.in_active_overlay(menu.tag)
    }

    fn node_screen_rect(&self, tag: i32) -> Option<Rect> {
        let node = self.nodes.get(&tag)?;
        let mut rect = Rect::from_wh(node.data.layout.w, node.data.layout.h);
        let mut current = tag;
        while current != 1 {
            let n = self.nodes.get(&current)?;
            if n.data.kind == MODAL_KIND {
                break;
            }
            rect = n.matrix().map_rect(rect).0;
            let parent = n.parent?;
            if let Some(p) = self.nodes.get(&parent)
                && p.data.kind != MODAL_KIND
            {
                rect.offset(p.axis(-p.scroll));
            }
            current = parent;
        }
        Some(rect)
    }

    fn menu_rows(&self, menu: &OpenMenu) -> std::ops::Range<usize> {
        let height = self.nodes[&1].data.layout.h;
        let available = height
            - 2. * (MENU_MARGIN + MENU_PAD_Y)
            - if menu.path.is_empty() { 0. } else { MENU_ROW_H };
        let count = menu.items().len();
        let visible = ((available / MENU_ROW_H) as usize).max(1).min(count);
        let mut first = menu.first.min(count - visible);
        if let Some(index) = menu.selected.filter(|&i| i < count) {
            first = first.min(index).max((index + 1).saturating_sub(visible));
        }
        first..first + visible
    }

    pub(crate) fn scroll_menu(&mut self, delta: f64) {
        let Some(menu) = &self.overlay.menu else {
            return;
        };
        let rows = self.menu_rows(menu);
        let last = menu.items().len() - rows.len();
        let next = if delta < 0. {
            (rows.start + 1).min(last)
        } else {
            rows.start.saturating_sub(1)
        };
        if delta != 0.
            && next != rows.start
            && let Some(menu) = &mut self.overlay.menu
        {
            menu.first = next;
            menu.selected = None;
        }
    }

    fn menu_layout(&self, menu: &OpenMenu) -> MenuLayout {
        let root = self.nodes[&1].data.layout;
        let (vw, vh) = (root.w.max(0.), root.h.max(0.));
        let actions = menu.items();
        let style = Style {
            foreground: 0x111827ff,
            size: MENU_FONT_SIZE,
            ..Style::default()
        };
        let max_text_w = (MENU_MAX_W - 2. * MENU_PAD_X).max(1.);
        let mut content_w = 0f32;
        for action in actions.iter().chain(menu.parent()) {
            let p = styled_paragraph(&action.title, style, max_text_w, &[], 1, true);
            let extra = if action.children.is_empty() { 0. } else { 20. };
            content_w = content_w.max(p.longest_line().ceil() + extra);
        }
        let max_w = if vw > 0. {
            MENU_MAX_W.min((vw - 2. * MENU_MARGIN).max(0.))
        } else {
            MENU_MAX_W
        };
        let nested = !menu.path.is_empty();
        let inline = nested && vh < 2. * (MENU_ROW_H + MENU_PAD_Y);
        let side = if inline {
            MENU_ROW_H.min(max_w / 2.)
        } else {
            0.
        };
        let rows = self.menu_rows(menu);
        let gutter = if rows.len() < actions.len() { 8. } else { 0. };
        let width =
            (content_w + 2. * MENU_PAD_X + side + gutter).clamp(MENU_MIN_W.min(max_w), max_w);
        let header = if nested && !inline { MENU_ROW_H } else { 0. };
        let list_height = rows.len() as f32 * MENU_ROW_H;
        let pad = ((vh - list_height - header) / 2.).clamp(0., MENU_PAD_Y);
        let height = 2. * pad + list_height + header;

        let mut x = menu.anchor.0;
        let mut y = menu.anchor.1;
        if vw > 0. && x + width > vw - MENU_MARGIN {
            x = (vw - width - MENU_MARGIN).max(MENU_MARGIN);
        }
        if vh > 0. && y + height > vh - MENU_MARGIN {
            y = (vh - height - MENU_MARGIN).max(MENU_MARGIN);
        }
        x = x.clamp(0., (vw - width).max(0.));
        y = y.clamp(0., (vh - height).max(0.));

        MenuLayout {
            rect: Rect::from_xywh(x, y, width, height),
            back: nested.then(|| {
                Rect::from_xywh(x, y + pad, if inline { side } else { width }, MENU_ROW_H)
            }),
            list: Rect::from_xywh(
                x + side,
                y + pad + header,
                (width - side - gutter).max(0.),
                list_height,
            ),
            rows,
        }
    }

    fn draw_menu(&self, menu: &OpenMenu, c: &Canvas) {
        let layout = self.menu_layout(menu);
        let rect = layout.rect;
        let shape = RRect::new_rect_xy(rect, MENU_RADIUS, MENU_RADIUS);

        let mut shadow = Paint::default();
        shadow
            .set_anti_alias(true)
            .set_color(Color::from_argb(42, 15, 23, 42));
        c.draw_rrect(
            RRect::new_rect_xy(rect.with_offset((0., 2.)), MENU_RADIUS, MENU_RADIUS),
            &shadow,
        );

        let mut fill = Paint::default();
        fill.set_anti_alias(true).set_color(Color::WHITE);
        c.draw_rrect(shape, &fill);

        let mut border = Paint::default();
        border
            .set_anti_alias(true)
            .set_stroke(true)
            .set_stroke_width(1.)
            .set_color(Color::from_rgb(203, 213, 225));
        c.draw_rrect(shape, &border);

        let inner_w = (layout.list.width() - 2. * MENU_PAD_X).max(1.);
        let arrow = |x: f32, y: f32, forward: bool, tint| {
            let mut paint = Paint::default();
            paint
                .set_anti_alias(true)
                .set_stroke_width(1.6)
                .set_color(color(tint));
            let start = if forward { x - 2. } else { x + 2. };
            let end = 2. * x - start;
            c.draw_line((start, y - 4.), (end, y), &paint);
            c.draw_line((start, y + 4.), (end, y), &paint);
        };
        if let (Some(parent), Some(back)) = (menu.parent(), layout.back) {
            if back.top == layout.list.top {
                arrow(back.center_x(), back.center_y(), false, 0x334155ff);
                c.draw_line(
                    (back.right, back.top + 4.),
                    (back.right, back.bottom - 4.),
                    &border,
                );
            } else {
                let label = styled_paragraph(
                    &parent.title,
                    Style {
                        foreground: 0x334155ff,
                        size: MENU_FONT_SIZE,
                        bold_end: parent.title.len() as u32,
                        ..Style::default()
                    },
                    (inner_w - 20.).max(1.),
                    &[],
                    1,
                    true,
                );
                let center = back.center_y();
                arrow(rect.left + MENU_PAD_X + 3., center, false, 0x334155ff);
                label.paint(
                    c,
                    (rect.left + MENU_PAD_X + 20., center - label.height() / 2.),
                );
                c.draw_line(
                    (rect.left + 6., back.bottom - 1.),
                    (rect.right - 6., back.bottom - 1.),
                    &border,
                );
            }
        }
        let actions = menu.items();
        let hidden = actions.len() - layout.rows.len();
        if hidden > 0 {
            let track = layout.list.height() - 4.;
            let thumb = (track * layout.rows.len() as f32 / actions.len() as f32).max(8.);
            let y =
                layout.list.top + 2. + (track - thumb) * layout.rows.start as f32 / hidden as f32;
            fill.set_color(color(0x78869bff));
            c.draw_round_rect(
                Rect::from_xywh(rect.right - 8., y, 4., thumb),
                2.,
                2.,
                &fill,
            );
        }
        for i in layout.rows.clone() {
            let action = &actions[i];
            let row = layout.row(i);
            let selected = menu.selected == Some(i) && !action.disabled;
            if selected {
                let mut highlight = Paint::default();
                highlight
                    .set_anti_alias(true)
                    .set_color(if action.destructive {
                        color(0xdc2626ff)
                    } else {
                        color(0x2563ebff)
                    });
                c.draw_round_rect(row.with_inset((4., 0.)), 5., 5., &highlight);
            }
            let foreground = if action.disabled {
                0x9ca3afff
            } else if selected {
                0xffffffff
            } else if action.destructive {
                0xdc2626ff
            } else {
                0x111827ff
            };
            let style = Style {
                foreground,
                size: MENU_FONT_SIZE,
                ..Style::default()
            };
            let width = if action.children.is_empty() {
                inner_w
            } else {
                arrow(
                    row.right - MENU_PAD_X - 3.,
                    row.center_y(),
                    true,
                    foreground,
                );
                (inner_w - 20.).max(1.)
            };
            let p = styled_paragraph(&action.title, style, width, &[], 1, true);
            let text_y = row.top + (MENU_ROW_H - p.height()).max(0.) * 0.5;
            p.paint(c, (row.left + MENU_PAD_X, text_y));
        }
    }
}
