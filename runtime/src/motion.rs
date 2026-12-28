use crate::scene::Scene;
use std::{error::Error, ffi::c_void, ptr::NonNull};
use winit::{
    raw_window_handle::{HasDisplayHandle, HasWindowHandle, RawDisplayHandle, RawWindowHandle},
    window::Window,
};

const FRAMES: u32 = 100;
unsafe extern "C" {
    fn fb_present_create(display: *mut c_void, surface: *mut c_void) -> *mut c_void;
    fn fb_present_pending(tracker: *mut c_void) -> i32;
    fn fb_present_begin(tracker: *mut c_void, id: u32) -> i32;
    fn fb_present_request(tracker: *mut c_void, id: u32) -> i32;
    fn fb_present_finish(tracker: *mut c_void) -> i32;
    fn fb_present_destroy(tracker: *mut c_void);
    fn fb_request_stop(status: i32) -> i32;
}
pub fn enabled() -> bool {
    matches!(
        std::env::var("FB_FRAME_PROBE").as_deref(),
        Ok("Motion" | "Slide")
    )
}
pub fn virtual_x11() -> bool {
    std::env::var("FB_VIRTUAL_X11").as_deref() == Ok("1")
}
pub struct Motion {
    tracker: Option<NonNull<c_void>>,
    redraw: Option<std::time::Instant>,
    frame: u32,
}
impl Motion {
    pub fn open(w: &Window) -> Result<Self, Box<dyn Error>> {
        if virtual_x11() {
            if std::env::var_os("FB_DRM_DEVICE").is_some() {
                return Err("Virtual X11 cannot collect DRM feedback".into());
            }
            crate::diagnostics::line(format_args!(
                "Virtual X11 functional test; no display timing"
            ));
            return Ok(Self {
                tracker: None,
                redraw: None,
                frame: 0,
            });
        }
        let RawDisplayHandle::Wayland(d) = w.display_handle()?.as_raw() else {
            return Err("Wayland display required".into());
        };
        let RawWindowHandle::Wayland(s) = w.window_handle()?.as_raw() else {
            return Err("Wayland surface required".into());
        };
        let tracker =
            NonNull::new(unsafe { fb_present_create(d.display.as_ptr(), s.surface.as_ptr()) })
                .ok_or("Wayland presentation clock or requested DRM output unavailable")?;
        crate::diagnostics::line(format_args!(
            "OUTPUT {:?} scale={}",
            w.inner_size(),
            w.scale_factor()
        ));
        Ok(Self {
            tracker: Some(tracker),
            redraw: None,
            frame: 0,
        })
    }
    pub fn schedule(&mut self, window: &Window, events: &winit::event_loop::ActiveEventLoop) {
        if let Some(next) = self.redraw {
            if std::time::Instant::now() >= next {
                self.redraw = None;
                events.set_control_flow(winit::event_loop::ControlFlow::Wait);
                window.request_redraw();
            } else {
                events.set_control_flow(winit::event_loop::ControlFlow::WaitUntil(next));
            }
        }
    }
    pub fn advance(&self, scene: &mut Scene) -> Result<Option<u32>, Box<dyn Error>> {
        if self.frame >= FRAMES || scene.empty() {
            return Ok(None);
        }
        let Some(tracker) = self.tracker else {
            return Ok(Some(scene.motion(self.frame)?));
        };
        if unsafe { fb_present_pending(tracker.as_ptr()) } < 0 {
            return Err("Feedback queue failed".into());
        }
        if self.frame > 0 && unsafe { fb_present_begin(tracker.as_ptr(), self.frame) } != 0 {
            return Err("DRM vblank failed".into());
        }
        Ok(Some(scene.motion(self.frame)?))
    }
    pub fn prepare(&self, window: &Window, x: u32, pixels: &[u32]) -> Result<(), Box<dyn Error>> {
        let size = window.inner_size();
        let pixel = |left: u32| {
            let row = 332 * size.height as usize / 600;
            let column = left as usize * size.width as usize / 800;
            pixels.get(row * size.width as usize + column).copied()
        };
        if pixel(x + 32) != Some(0x57d9b1)
            || pixel(x + 3) != Some(0x57d9b1)
            || pixel(x - 3) == Some(0x57d9b1)
        {
            return Err("Skia marker pixel mismatch".into());
        }
        let Some(tracker) = self.tracker else {
            return Ok(());
        };
        if self.frame == 0 && unsafe { fb_present_begin(tracker.as_ptr(), self.frame) } != 0 {
            return Err("Initial DRM vblank failed".into());
        }
        if unsafe { fb_present_request(tracker.as_ptr(), self.frame) } != 0 {
            return Err("Feedback request failed".into());
        }
        window.pre_present_notify();
        Ok(())
    }
    pub fn submitted(&mut self, w: &Window) -> Result<(), Box<dyn Error>> {
        let Some(tracker) = self.tracker else {
            crate::diagnostics::line(format_args!("X11_BUFFER {}", self.frame));
            self.frame += 1;
            if self.frame < FRAMES {
                self.redraw =
                    Some(std::time::Instant::now() + std::time::Duration::from_millis(16));
            } else if unsafe { fb_request_stop(0) } != 0 {
                return Err("Virtual X11 stop failed".into());
            }
            return Ok(());
        };
        if self.frame == 0
            && std::env::var_os("FB_DRM_DEVICE").is_none()
            && unsafe { fb_present_finish(tracker.as_ptr()) } != 0
        {
            return Err("First presentation failed".into());
        }
        self.frame += 1;
        if self.frame < FRAMES {
            w.request_redraw()
        } else if unsafe { fb_present_finish(tracker.as_ptr()) } != 0
            || unsafe { fb_request_stop(0) } != 0
        {
            return Err("Feedback drain or stop failed".into());
        }
        Ok(())
    }
}
impl Drop for Motion {
    fn drop(&mut self) {
        if let Some(tracker) = self.tracker {
            unsafe { fb_present_destroy(tracker.as_ptr()) }
        }
    }
}
