use super::{Event, window_proxy};
use std::{
    ffi::{CStr, c_char, c_void},
    ptr::NonNull,
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc::{self, Sender},
    },
    time::{Duration, Instant},
};
use winit::{
    event_loop::{ActiveEventLoop, ControlFlow},
    raw_window_handle::{HasDisplayHandle, HasWindowHandle, RawDisplayHandle, RawWindowHandle},
    window::Window,
};

unsafe extern "C" {
    fn desktop_parent_create(display: *mut c_void, surface: *mut c_void) -> *mut c_void;
    fn desktop_parent_poll(parent: *mut c_void, requested: i32) -> *const c_char;
    fn desktop_parent_release(parent: *mut c_void);
    fn desktop_parent_destroy(parent: *mut c_void);
}

static SERIAL: AtomicU64 = AtomicU64::new(1);

#[unsafe(no_mangle)]
unsafe extern "C" fn fb_picker_export(handle: *mut c_char, capacity: usize) -> u64 {
    if handle.is_null() || capacity < 2 {
        return 0;
    }
    let Some(proxy) = window_proxy() else {
        return 0;
    };
    let id = SERIAL.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel();
    if id == 0 || proxy.send_event(Event::ExportParent(id, tx)).is_err() {
        return 0;
    }
    if let Ok(bytes) = rx.recv_timeout(Duration::from_millis(500))
        && bytes.len() <= capacity
    {
        unsafe {
            handle
                .cast::<u8>()
                .copy_from_nonoverlapping(bytes.as_ptr(), bytes.len())
        };
        return id;
    }
    let _ = proxy.send_event(Event::ReleaseParent(id));
    0
}

#[unsafe(no_mangle)]
extern "C" fn fb_picker_release(id: u64) {
    if let Some(proxy) = window_proxy() {
        let _ = proxy.send_event(Event::ReleaseParent(id));
    }
}

pub(super) struct Exporter {
    native: NonNull<c_void>,
    active: Option<u64>,
    reply: Option<Sender<Vec<u8>>>,
}

impl Exporter {
    pub fn new(window: &Window) -> Option<Self> {
        let RawDisplayHandle::Wayland(display) = window.display_handle().ok()?.as_raw() else {
            return None;
        };
        let RawWindowHandle::Wayland(surface) = window.window_handle().ok()?.as_raw() else {
            return None;
        };
        let native = NonNull::new(unsafe {
            desktop_parent_create(display.display.as_ptr(), surface.surface.as_ptr())
        })?;
        Some(Self {
            native,
            active: None,
            reply: None,
        })
    }

    pub fn request(&mut self, id: u64, reply: Sender<Vec<u8>>) {
        if self.active.is_none() {
            self.active = Some(id);
            self.reply = Some(reply);
        }
    }

    pub fn release(&mut self, id: u64) {
        if self.active == Some(id) {
            self.reply = None;
            self.active = None;
            unsafe { desktop_parent_release(self.native.as_ptr()) };
        }
    }

    pub fn poll(&mut self, events: &ActiveEventLoop) {
        let value =
            unsafe { desktop_parent_poll(self.native.as_ptr(), self.reply.is_some().into()) };
        let Some(reply) = self.reply.take() else {
            return;
        };
        if value.is_null() {
            self.reply = Some(reply);
            let due = Instant::now() + Duration::from_millis(8);
            match events.control_flow() {
                ControlFlow::Poll => (),
                ControlFlow::WaitUntil(t) if t <= due => (),
                _ => events.set_control_flow(ControlFlow::WaitUntil(due)),
            }
        } else {
            let value = unsafe { CStr::from_ptr(value) };
            if !value.is_empty() {
                let _ = reply.send(value.to_bytes_with_nul().to_vec());
            }
        }
    }
}

impl Drop for Exporter {
    fn drop(&mut self) {
        unsafe { desktop_parent_destroy(self.native.as_ptr()) };
    }
}
