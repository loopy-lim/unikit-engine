use super::{Alert, decode};
use crate::scene::{
    Canvas, Color, Paint, Probe, Rect, Scene, Style, action::step_selection, borrowed, color,
    overlay, styled_paragraph,
};
use accesskit::{Action, ActionRequest, Node, NodeId, Role, TreeUpdate};
use skia_safe::textlayout::Paragraph;
use std::{
    ffi::c_void,
    panic::{AssertUnwindSafe, catch_unwind},
};
use winit::{
    event::{ElementState, MouseButton, MouseScrollDelta, WindowEvent},
    keyboard::{Key, ModifiersState, NamedKey},
};

#[unsafe(no_mangle)]
unsafe extern "C" fn fb_show_alert(
    ctx: *mut c_void,
    epoch: u64,
    request: u64,
    bytes: *const u8,
    len: u32,
) -> i32 {
    if ctx.is_null()
        || !ctx.cast::<Probe>().is_aligned()
        || epoch == 0
        || request == 0
        || len > 65536
    {
        return 1;
    }
    catch_unwind(AssertUnwindSafe(|| {
        let host = unsafe { &*ctx.cast::<Probe>() };
        if epoch != host.scene.epoch {
            return 1;
        }
        let Some(dialog) = (unsafe { borrowed(bytes, len) }).and_then(decode) else {
            return 1;
        };
        let alert = Alert {
            epoch,
            request,
            selected: dialog.initial,
            dialog: dialog.into(),
            id: overlay::popup_id(),
            pressed: None,
            presented: false,
            scroll: None,
            text_scroll: 0.,
        };
        if host.window.as_ref().is_some_and(|w| w.show_alert(alert)) {
            0
        } else {
            2
        }
    }))
    .unwrap_or(3)
}

#[unsafe(no_mangle)]
unsafe extern "C" fn fb_dismiss_sheet(ctx: *mut c_void, epoch: u64, request: u64) -> i32 {
    if ctx.is_null() || !ctx.cast::<Probe>().is_aligned() || epoch == 0 || request == 0 {
        return 1;
    }
    catch_unwind(AssertUnwindSafe(|| {
        let host = unsafe { &*ctx.cast::<Probe>() };
        if epoch != host.scene.epoch {
            return 1;
        }
        if host
            .window
            .as_ref()
            .is_some_and(|w| w.dismiss_sheet(epoch, request))
        {
            0
        } else {
            2
        }
    }))
    .unwrap_or(3)
}

const ROW: f32 = 44.;
const MIN_BUTTON: f32 = 24.;
struct Layout {
    rect: Rect,
    title: Option<Paragraph>,
    message: Option<Paragraph>,
    list: Rect,
    text_top: f32,
    text_limit: f32,
    text_scroll: f32,
    limit: f32,
    scroll: f32,
}

impl Layout {
    fn button(&self, index: usize) -> Rect {
        Rect::from_xywh(
            self.rect.left + 12.,
            self.list.top + (ROW * index as f32 - self.scroll),
            (self.rect.width() - 24.).max(1.),
            self.list.height().clamp(MIN_BUTTON, ROW - 4.),
        )
    }
    fn visible(&self, index: usize) -> bool {
        let row = self.button(index);
        row.top >= self.list.top && row.bottom <= self.list.bottom
    }

    fn reveal(&self, index: usize) -> f32 {
        let bottom = (self.list.height() - ROW - 4.).max(0.);
        let top = index as f32 * ROW;
        self.scroll.clamp(top - bottom, top).min(self.limit)
    }

    fn hit(&self, pos: (f32, f32), count: usize) -> Option<usize> {
        let inside =
            |r: Rect| pos.0 >= r.left && pos.0 < r.right && pos.1 >= r.top && pos.1 < r.bottom;
        if !inside(self.list) {
            return None;
        }
        (0..count).find(|&i| inside(self.button(i)))
    }
}

impl Alert {
    fn layout(&self, width: f32, height: f32) -> Layout {
        let w = (width - 32.).clamp(1., 420.);
        let label = |text: &str, heading: bool| {
            (!text.is_empty()).then(|| {
                styled_paragraph(
                    text,
                    Style {
                        foreground: match (self.dialog.dark, heading) {
                            (true, true) => 0xffffffff,
                            (true, false) => 0xd8dde6ff,
                            (false, true) => 0x152138ff,
                            (false, false) => 0x49576aff,
                        },
                        size: if heading { 20. } else { 15. },
                        bold_end: if heading { text.len() as u32 } else { 0 },
                        ..Style::default()
                    },
                    (w - 48.).max(1.),
                    &[],
                    0,
                    false,
                )
            })
        };
        let title = label(&self.dialog.title, true);
        let message = label(&self.dialog.message, false);
        let text_height = match (&title, &message) {
            (Some(a), Some(b)) => a.height() + 8. + b.height(),
            (Some(p), None) | (None, Some(p)) => p.height(),
            (None, None) => 0.,
        };
        let full_header = if text_height > 0. {
            text_height + 40.
        } else {
            32.
        };
        let actions_height = self.dialog.buttons.len() as f32 * ROW + 12.;
        let total = full_header + actions_height;
        let available = (height - 32.).max(2. * ROW).min(height.max(1.));
        let h = total.min(available);
        let rect = Rect::from_xywh(
            ((width - w) / 2.).round(),
            ((height - h) / 2.).round(),
            w,
            h,
        );
        let first_line = title
            .as_ref()
            .or(message.as_ref())
            .map_or(0., |p| p.height().min(24.));
        let room = h - ROW - 4.;
        let (header, text_top, text_limit) = if full_header <= room {
            (full_header, 20., 0.)
        } else if h < first_line + MIN_BUTTON || first_line == 0. {
            (0., 0., 0.)
        } else if text_height + MIN_BUTTON <= h {
            let header = room.max(text_height);
            (header, ((header - text_height) / 2.).floor(), 0.)
        } else {
            let header = (h * 0.55).min(h - (ROW - 4.)).max(first_line);
            let top = (header - first_line).clamp(0., 20.);
            (header, top, (text_height + 2. * top - header).max(0.))
        };
        let list = Rect::new(rect.left, rect.top + header, rect.right, rect.bottom);
        let limit = (actions_height - list.height().max(ROW + 12.)).max(0.);
        let mut layout = Layout {
            rect,
            title,
            message,
            list,
            text_top,
            text_limit,
            text_scroll: self.text_scroll.min(text_limit),
            limit,
            scroll: self.scroll.unwrap_or_default().min(limit),
        };
        if self.scroll.is_none() {
            layout.scroll = layout.reveal(self.selected);
        }
        layout
    }

    fn select(&mut self, layout: &Layout, i: usize) {
        self.selected = i;
        self.reveal(layout, i);
    }

    fn reveal(&mut self, layout: &Layout, i: usize) {
        self.pressed = None;
        self.scroll = Some(layout.reveal(i));
    }
}

impl Scene {
    pub(crate) fn has_alert(&self) -> bool {
        !self.alerts.is_empty()
    }

    pub(crate) fn alert_presented(&mut self) {
        if let Some(alert) = self.alerts.front_mut() {
            alert.presented = true;
        }
    }

    pub(crate) fn show_alert(&mut self, alert: Alert) -> Result<bool, &'static str> {
        if alert.epoch != self.epoch {
            return Ok(false);
        }
        if self.alerts.len() >= 8 {
            return Err("Alert queue full");
        }
        let first = !self.has_alert();
        if first {
            self.dismiss_menu()?;
            self.clear_selection(None);
            if let Some(tag) = self.active() {
                self.nodes.get_mut(&tag).unwrap().editor.clear_preedit();
            }
        }
        self.alerts.push_back(alert);
        Ok(first)
    }

    pub(crate) fn dismiss_sheet(&mut self, epoch: u64, request: u64) -> Result<bool, &'static str> {
        if !self.alerts.front().is_some_and(|a| {
            a.dialog.sheet && a.epoch == epoch && a.request == request && self.epoch == epoch
        }) {
            return Ok(false);
        }
        self.finish_alert(u32::MAX)
    }

    fn respond(&mut self, i: usize) -> Result<bool, &'static str> {
        let Some(alert) = self.alerts.front() else {
            return Ok(false);
        };
        if !alert.presented || alert.dialog.buttons.get(i).is_none_or(|b| b.disabled) {
            return Ok(true);
        }
        self.finish_alert(i as u32)
    }

    fn finish_alert(&mut self, index: u32) -> Result<bool, &'static str> {
        unsafe extern "C" {
            fn fb_alert_response(epoch: u64, request: u64, index: u32) -> i32;
        }
        let alert = &self.alerts[0];
        if unsafe { fb_alert_response(alert.epoch, alert.request, index) } != 0 {
            return Err("Alert delivery failed");
        }
        self.alerts.pop_front();
        Ok(true)
    }

    pub(crate) fn alert_event(
        &mut self,
        event: &WindowEvent,
        cursor: Option<(f32, f32)>,
        mods: ModifiersState,
        scale: f64,
    ) -> Result<bool, &'static str> {
        let Some(active) = self.alerts.front_mut() else {
            return Ok(false);
        };
        if !active.presented
            && matches!(
                event,
                WindowEvent::KeyboardInput { .. }
                    | WindowEvent::MouseInput { .. }
                    | WindowEvent::MouseWheel { .. }
                    | WindowEvent::Ime(_)
            )
        {
            return Ok(true);
        }
        let root = self.nodes[&1].data.layout;
        let count = active.dialog.buttons.len();
        match event {
            WindowEvent::KeyboardInput {
                event,
                is_synthetic,
                ..
            } => {
                if event.state != ElementState::Pressed || *is_synthetic {
                    return Ok(true);
                }
                if event.logical_key == NamedKey::F5 {
                    return Ok(false);
                }
                if mods.control_key() || mods.alt_key() || mods.super_key() {
                    return Ok(true);
                }
                let Key::Named(key) = event.logical_key else {
                    return Ok(true);
                };
                let i = active.selected;
                let layout = active.layout(root.w, root.h);
                match key {
                    NamedKey::Escape if !event.repeat => {
                        if let Some(i) = active.dialog.cancel {
                            return self.respond(i);
                        }
                    }
                    NamedKey::Enter | NamedKey::Space if !event.repeat => {
                        if layout.visible(i) {
                            return self.respond(i);
                        }
                        active.select(&layout, i);
                    }
                    NamedKey::Home
                    | NamedKey::End
                    | NamedKey::ArrowUp
                    | NamedKey::ArrowDown
                    | NamedKey::Tab => {
                        let current = (!matches!(key, NamedKey::Home | NamedKey::End)).then_some(i);
                        let forward = matches!(key, NamedKey::Home | NamedKey::ArrowDown)
                            || (key == NamedKey::Tab && !mods.shift_key());
                        if let Some(next) = step_selection(&active.dialog.buttons, current, forward)
                        {
                            active.select(&layout, next);
                        }
                    }
                    NamedKey::PageUp | NamedKey::PageDown => {
                        active.pressed = None;
                        let delta = if key == NamedKey::PageUp { -1. } else { 1. };
                        let page = (layout.list.top - layout.rect.top) * 0.8;
                        active.text_scroll =
                            (layout.text_scroll + delta * page).clamp(0., layout.text_limit);
                        if active.text_scroll == layout.text_scroll {
                            active.scroll = Some(
                                (layout.scroll + delta * layout.list.height() * 0.8)
                                    .clamp(0., layout.limit),
                            );
                        }
                    }
                    _ => (),
                }
            }
            WindowEvent::MouseInput {
                button: MouseButton::Left,
                state,
                ..
            } => {
                let layout = active.layout(root.w, root.h);
                let hit = cursor
                    .and_then(|point| layout.hit(point, count))
                    .filter(|&i| !active.dialog.buttons[i].disabled);
                if *state == ElementState::Pressed {
                    active.pressed = None;
                    if let Some((x, y)) = cursor
                        && let Some((when, (px, py))) = self.last_alert_click
                        && when.elapsed() < std::time::Duration::from_millis(350)
                        && (x - px).hypot(y - py) <= 5.
                    {
                        return Ok(true);
                    }
                    if let Some(i) = hit {
                        if !layout.visible(i) {
                            active.select(&layout, i);
                            self.last_alert_click = cursor.map(|p| (std::time::Instant::now(), p));
                        } else {
                            active.pressed = Some(i);
                            active.selected = i;
                            active.scroll = Some(layout.scroll);
                        }
                    }
                } else if let Some(i) = active.pressed.take()
                    && hit == Some(i)
                    && let Some(point) = cursor
                {
                    self.last_alert_click = Some((std::time::Instant::now(), point));
                    return self.respond(i);
                }
            }
            WindowEvent::MouseWheel { delta, .. } => {
                let layout = active.layout(root.w, root.h);
                let dy = match delta {
                    MouseScrollDelta::LineDelta(_, y) => y * ROW,
                    MouseScrollDelta::PixelDelta(p) => p.to_logical::<f32>(scale).y,
                };
                if layout.text_limit > 0. && cursor.is_some_and(|(_, y)| y < layout.list.top) {
                    active.text_scroll = (layout.text_scroll - dy).clamp(0., layout.text_limit);
                } else {
                    active.scroll = Some((layout.scroll - dy).clamp(0., layout.limit));
                }
                active.pressed = None;
            }
            WindowEvent::MouseInput { .. } | WindowEvent::Ime(_) => (),
            WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
                active.pressed = None;
                active.scroll = None;
                return Ok(false);
            }
            WindowEvent::CursorLeft { .. } | WindowEvent::Focused(false) => {
                active.pressed = None;
                return Ok(false);
            }
            _ => return Ok(false),
        }
        Ok(true)
    }

    pub(in crate::scene) fn draw_alert(&self, c: &Canvas) {
        let Some(active) = self.alerts.front() else {
            return;
        };
        let root = self.nodes[&1].data.layout;
        let layout = active.layout(root.w, root.h);
        let rect = layout.rect;
        let dark = active.dialog.dark;
        let mut paint = Paint::default();
        paint
            .set_anti_alias(true)
            .set_color(Color::from_argb(115, 13, 22, 36));
        c.draw_rect(Rect::from_wh(root.w, root.h), &paint);
        paint.set_color(color(if dark { 0x202937ff } else { 0xffffffff }));
        let radius = if layout.list.height() <= ROW { 8. } else { 14. };
        let outline = skia_safe::RRect::new_rect_xy(rect, radius, radius);
        c.draw_rrect(outline, &paint);
        c.save();
        c.clip_rrect(outline, None, true);
        let header = Rect::new(rect.left, rect.top, rect.right, layout.list.top);
        c.save();
        c.clip_rect(header, None, false);
        let mut y = rect.top + layout.text_top - layout.text_scroll;
        for p in layout.title.iter().chain(&layout.message) {
            p.paint(c, (rect.left + 24., y));
            y += p.height() + 8.;
        }
        c.restore();
        c.save();
        c.clip_rect(layout.list, None, false);
        for (i, action) in active.dialog.buttons.iter().enumerate() {
            let r = layout.button(i);
            if r.top >= rect.bottom || r.bottom <= layout.list.top {
                continue;
            }
            let selected = i == active.selected;
            let bg = match (selected, action.destructive, dark) {
                (true, true, _) => 0xb32838ff,
                (true, _, _) => 0x2455c6ff,
                (false, _, true) => 0x313d50ff,
                _ => 0xeff3faff,
            };
            paint.set_color(color(bg));
            c.draw_round_rect(r, 7., 7., &paint);
            if dark && selected {
                paint
                    .set_color(color(0xd8e5ffff))
                    .set_style(skia_safe::paint::Style::Stroke)
                    .set_stroke_width(2.);
                c.draw_round_rect(r.with_inset((1., 1.)), 6., 6., &paint);
                paint.set_style(skia_safe::paint::Style::Fill);
            }
            let foreground = match (selected, action.destructive, dark) {
                (_, _, true) if action.disabled => 0xa8b2c1ff,
                (_, _, false) if action.disabled => 0x697589ff,
                (true, _, _) => 0xffffffff,
                (false, true, true) => 0xffa4aaff,
                (false, true, _) => 0xad172aff,
                (false, false, true) => 0xe1eaffff,
                _ => 0x213861ff,
            };
            let p = styled_paragraph(
                &action.title,
                Style {
                    size: 15.,
                    foreground,
                    alignment: 2,
                    ..Style::default()
                },
                (r.width() - 16.).max(1.),
                &[],
                1,
                true,
            );
            p.paint(c, (r.left + 8., r.top + (r.height() - p.height()) * 0.5));
        }
        c.restore();
        for (area, limit, scroll) in [
            (header, layout.text_limit, layout.text_scroll),
            (layout.list, layout.limit, layout.scroll),
        ] {
            if limit <= 0. || area.height() < 16. {
                continue;
            }
            let inset = (area.height() * 0.25).min(6.);
            let track = area.height() - 2. * inset;
            let minimum = (track * 0.5).clamp(6., 12.);
            let thumb = (track * area.height() / (area.height() + limit)).max(minimum);
            let top = area.top + inset + (track - thumb) * scroll / limit;
            paint.set_color(color(if dark { 0xabb9cfff } else { 0x78869bff }));
            c.draw_round_rect(
                Rect::from_xywh(rect.right - 8., top, 4., thumb),
                2.,
                2.,
                &paint,
            );
        }
        c.restore();
    }

    pub(in crate::scene) fn access_alert(
        &self,
        root: &mut Node,
        matrix: &skia_safe::Matrix,
        update: &mut TreeUpdate,
    ) -> bool {
        let Some(active) = self.alerts.front() else {
            return false;
        };
        let viewport = self.nodes[&1].data.layout;
        let layout = active.layout(viewport.w, viewport.h);
        let bounds = |rect| {
            let r = matrix.map_rect(rect).0;
            accesskit::Rect::new(r.left.into(), r.top.into(), r.right.into(), r.bottom.into())
        };
        let mut dialog = Node::new(if active.dialog.sheet {
            Role::Dialog
        } else {
            Role::AlertDialog
        });
        dialog.set_label(active.dialog.title.clone());
        dialog.set_description(active.dialog.message.clone());
        dialog.set_modal();
        dialog.set_clips_children();
        dialog.set_bounds(bounds(layout.rect));
        root.push_child(NodeId(active.id));
        let mut list = Node::new(Role::ScrollView);
        if layout.limit > 0. {
            list.set_clips_children();
            list.set_bounds(bounds(layout.list));
            list.set_scroll_y(layout.scroll as f64);
            list.set_scroll_y_min(0.);
            list.set_scroll_y_max(layout.limit as f64);
        }
        for (i, action) in active.dialog.buttons.iter().enumerate() {
            let id = NodeId(active.id + 1 + i as u64);
            let mut item = Node::new(Role::Button);
            item.set_label(action.title.clone());
            item.set_bounds(bounds(layout.button(i)));
            if action.disabled {
                item.set_disabled();
            } else {
                item.add_action(Action::Click);
                item.add_action(Action::Focus);
            }
            if layout.limit > 0. {
                item.add_action(Action::ScrollIntoView);
                list.push_child(id);
            } else {
                dialog.push_child(id);
            }
            if i == active.selected {
                update.focus = id;
            }
            update.nodes.push((id, item));
        }
        if layout.limit > 0. {
            let id = NodeId(active.id + 33);
            dialog.push_child(id);
            update.nodes.push((id, list));
        }
        update.nodes.push((NodeId(active.id), dialog));
        true
    }

    pub(in crate::scene) fn access_alert_action(
        &mut self,
        request: ActionRequest,
    ) -> Result<bool, &'static str> {
        let Some(active) = self.alerts.front_mut() else {
            return Ok(false);
        };
        let Some(index) = request.target_node.0.checked_sub(active.id + 1) else {
            return Ok(false);
        };
        let Some(button) = active.dialog.buttons.get(index as usize) else {
            return Ok(false);
        };
        if button.disabled && request.action != Action::ScrollIntoView {
            return Ok(false);
        }
        match request.action {
            Action::Click | Action::Focus | Action::ScrollIntoView => {
                let root = self.nodes[&1].data.layout;
                let layout = active.layout(root.w, root.h);
                let index = index as usize;
                if request.action == Action::Click && layout.visible(index) {
                    return self.respond(index);
                }
                if request.action == Action::ScrollIntoView {
                    active.reveal(&layout, index);
                } else {
                    active.select(&layout, index);
                }
                Ok(true)
            }
            _ => Ok(false),
        }
    }
}
