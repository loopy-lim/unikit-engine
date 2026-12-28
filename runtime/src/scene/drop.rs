use super::{Input, Scene};
use std::time::{Duration, Instant};
use winit::{
    event::WindowEvent,
    raw_window_handle::{HasWindowHandle, RawWindowHandle},
    window::Window,
};
use x11rb::{protocol::xproto::ConnectionExt, rust_connection::RustConnection};

impl Input {
    pub(super) fn component(
        mut self,
        phase: u32,
        index: i32,
        data: &[u8],
    ) -> Result<(), &'static str> {
        unsafe extern "C" {
            fn fb_dispatch_component(
                event: *const Input,
                index: i32,
                bytes: *const u8,
                length: u32,
            ) -> i32;
        }
        self.phase = phase;
        if unsafe { fb_dispatch_component(&self, index, data.as_ptr(), data.len() as u32) } != 0 {
            return Err("Component queue closed");
        }
        Ok(())
    }
}

#[derive(Default)]
pub(crate) struct DropSession {
    connection: Option<RustConnection>,
    until: Option<Instant>,
    epoch: u64,
    offered: usize,
    target: Option<Input>,
    files: Vec<u8>,
    count: usize,
    invalid: bool,
}

impl DropSession {
    pub(crate) fn xid(window: &Window) -> Option<u32> {
        match window.window_handle().ok()?.as_raw() {
            RawWindowHandle::Xlib(handle) => Some(handle.window as u32),
            RawWindowHandle::Xcb(handle) => Some(handle.window.get()),
            _ => None,
        }
    }

    fn position(&mut self, window: &Window, scale: f64) -> Option<(f32, f32)> {
        let xid = Self::xid(window)?;
        if self.connection.is_none() {
            self.connection = Some(RustConnection::connect(None).ok()?.0);
        }
        let pointer = self
            .connection
            .as_ref()?
            .query_pointer(xid)
            .ok()?
            .reply()
            .ok()?;
        pointer.same_screen.then_some((
            pointer.win_x as f32 / scale as f32,
            pointer.win_y as f32 / scale as f32,
        ))
    }

    fn hit(&mut self, scene: &Scene, window: &Window, scale: f64) -> Option<Input> {
        let (x, y) = self.position(window, scale)?;
        let mut tag = scene.hit(x, y)?;
        loop {
            let n = scene.nodes.get(&tag)?;
            if n.data.kind == 11 && n.data.overlay_flags == 1 && scene.pointer_path(tag) {
                return scene.input(tag, x, y);
            }
            tag = n.parent?;
        }
    }

    fn leave(&mut self, scene: &Scene) -> Result<(), &'static str> {
        if let Some(target) = self.target.take().filter(|&input| scene.current(input)) {
            target.component(8, 0, &[])?;
        }
        Ok(())
    }

    pub(crate) fn event(&mut self, scene: &Scene, event: &WindowEvent) -> Result<(), &'static str> {
        match event {
            WindowEvent::HoveredFile(path) => {
                if self.until.is_none() {
                    self.until = Some(Instant::now() + Duration::from_secs(60));
                    self.epoch = scene.epoch;
                }
                self.offered += 1;
                self.invalid |= self.offered > 128 || !path.is_absolute() || !path.is_file();
            }
            WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
                self.leave(scene)?
            }
            WindowEvent::HoveredFileCancelled => {
                self.leave(scene)?;
                *self = Self::default();
            }
            WindowEvent::DroppedFile(path) if self.until.is_some() => {
                self.count += 1;
                if self.invalid
                    || self.count > self.offered
                    || !path.is_absolute()
                    || !path.is_file()
                {
                    self.invalid = true;
                    return Ok(());
                }
                let Ok(url) = reqwest::Url::from_file_path(path) else {
                    self.invalid = true;
                    return Ok(());
                };
                if self.files.len() + url.as_str().len() + 1 > 1024 * 1024 {
                    self.invalid = true;
                } else {
                    self.files.extend_from_slice(url.as_str().as_bytes());
                    self.files.push(0);
                }
            }
            _ => (),
        }
        Ok(())
    }

    pub(crate) fn update(
        &mut self,
        scene: &Scene,
        window: &Window,
        scale: f64,
        interactive: bool,
    ) -> Result<bool, &'static str> {
        let Some(until) = self.until else {
            return Ok(false);
        };
        if self.invalid
            || scene.has_alert()
            || Instant::now() >= until
            || self.epoch != scene.epoch
            || (!interactive && self.count != 0)
        {
            self.leave(scene)?;
            *self = Self::default();
            return Ok(false);
        }
        if !interactive {
            return Ok(true);
        }
        self.target = self.target.filter(|&input| scene.current(input));
        let next = self.hit(scene, window, scale);
        if self.target.map(|i| i.tag) != next.map(|i| i.tag) {
            self.leave(scene)?;
            if let Some(target) = next {
                target.component(6, 0, &[])?;
            }
        }
        if self.target != next
            && let Some(target) = next
        {
            target.component(7, 0, &[])?;
        }
        self.target = next;
        if self.count != 0 {
            if let Some(target) = self.target {
                target.component(9, 0, &self.files)?;
            }
            self.leave(scene)?;
            *self = Self::default();
            return Ok(false);
        }
        Ok(true)
    }
}
