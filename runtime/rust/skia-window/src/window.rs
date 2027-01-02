use crate::access;
use crate::images::{Fetched, ImageFetch, Images};
use accesskit::Action;
use accesskit_winit::Adapter;
use raw_window_handle::{HasDisplayHandle, HasWindowHandle, RawDisplayHandle, RawWindowHandle};
use softbuffer::{Context, Surface};
use std::ffi::{CStr, CString, OsStr, c_char, c_int, c_void};
use std::num::NonZeroU32;
use std::os::unix::ffi::OsStrExt;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime};
use winit::application::ApplicationHandler;
use winit::dpi::{LogicalSize, PhysicalPosition};
use winit::event::{Ime, KeyEvent, MouseButton, MouseScrollDelta, WindowEvent};
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop, EventLoopProxy};
use winit::keyboard::{Key, ModifiersState};
use winit::window::{CursorIcon, Fullscreen, Theme, Window, WindowId, WindowLevel};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

const MAX_EDGE: u32 = 16384;
const MAX_PIXELS: u64 = 16_777_216;
const MAX_IMAGE_REQUEST: usize = (1 << 20) + 96 * 1024;

mod phase {
    pub const MOVE: u32 = 0;
    pub const DOWN: u32 = 1;
    pub const UP: u32 = 2;
    pub const CANCEL: u32 = 3;
    pub const LEAVE: u32 = 4;
}

mod surface {
    pub const DETACH: u32 = 0;
    pub const XLIB: u32 = 1;
    pub const XCB: u32 = 2;
    pub const WAYLAND: u32 = 3;
}

mod access_action {
    pub const FOCUS: u32 = 1;
    pub const CLICK: u32 = 2;
}

#[repr(C)]
struct UnikitHost {
    _private: [u8; 0],
}

#[repr(C)]
#[derive(Clone, Copy)]
struct UnikitHostCallbacks {
    wake: Option<unsafe extern "C" fn(*mut c_void)>,
    request_redraw: Option<unsafe extern "C" fn(*mut c_void)>,
    set_ime_allowed: Option<unsafe extern "C" fn(*mut c_void, bool)>,
    set_cursor: Option<unsafe extern "C" fn(*mut c_void, u32)>,
    request_image: Option<unsafe extern "C" fn(*mut c_void, u64, *const c_char, usize)>,
    set_title: Option<unsafe extern "C" fn(*mut c_void, *const c_char, usize)>,
    set_fullscreen: Option<unsafe extern "C" fn(*mut c_void, bool)>,
    set_always_on_top: Option<unsafe extern "C" fn(*mut c_void, bool)>,
    set_decorated: Option<unsafe extern "C" fn(*mut c_void, bool)>,
    set_visible: Option<unsafe extern "C" fn(*mut c_void, bool)>,
    set_size: Option<unsafe extern "C" fn(*mut c_void, u32, u32)>,
    focus_window: Option<unsafe extern "C" fn(*mut c_void)>,
}

unsafe extern "C" {
    fn unikit_host_create(
        app: *const c_char,
        bundle_dir: *const c_char,
        storage_path: *const c_char,
        width: f32,
        height: f32,
        scale: f32,
        dark: bool,
        callbacks: *const UnikitHostCallbacks,
        callback_ctx: *mut c_void,
    ) -> *mut UnikitHost;
    fn unikit_host_destroy(host: *mut UnikitHost);
    fn unikit_host_drain(host: *mut UnikitHost);
    fn unikit_host_tick(host: *mut UnikitHost);
    fn unikit_host_next_deadline_ms(host: *const UnikitHost) -> i64;
    fn unikit_host_resize(host: *mut UnikitHost, width: f32, height: f32, scale: f32);
    fn unikit_host_set_refresh_rate(host: *mut UnikitHost, millihertz: u32);
    fn unikit_host_focus(host: *mut UnikitHost, active: bool);
    fn unikit_host_appearance(host: *mut UnikitHost, dark: bool);
    fn unikit_host_pointer_modifiers(host: *mut UnikitHost, shift: bool);
    fn unikit_host_pointer(host: *mut UnikitHost, phase: u32, x: f32, y: f32);
    fn unikit_host_wheel(host: *mut UnikitHost, x: f32, y: f32, dx: f32, dy: f32);
    fn unikit_host_preedit(host: *mut UnikitHost, utf8: *const c_char, len: usize);
    fn unikit_host_key(
        host: *mut UnikitHost,
        key: *const c_char,
        key_len: usize,
        text: *const c_char,
        text_len: usize,
        shift: bool,
        ime: bool,
    );
    fn unikit_host_image_ready(host: *mut UnikitHost, id: u64, bytes: *const u8, len: usize);
    fn unikit_host_render_xrgb(
        host: *mut UnikitHost,
        out_pixels: *mut u32,
        width: u32,
        height: u32,
        scale: f32,
    ) -> bool;
    fn unikit_host_needs_redraw(host: *const UnikitHost) -> bool;
    fn unikit_host_reload(host: *mut UnikitHost) -> bool;
    fn unikit_host_accessibility_json(
        host: *const UnikitHost,
        cb: unsafe extern "C" fn(*mut c_void, *const c_char, usize),
        ctx: *mut c_void,
    ) -> bool;
    fn unikit_host_accessibility_action(host: *mut UnikitHost, node_id: u64, action: u32) -> bool;
    fn unikit_host_accessibility_revision(host: *const UnikitHost) -> u64;
    fn unikit_host_attach_surface(
        host: *mut UnikitHost,
        surface_kind: u32,
        display: *mut c_void,
        window: usize,
    ) -> bool;
    fn unikit_host_present_gpu(
        host: *mut UnikitHost,
        width: u32,
        height: u32,
        scale: f32,
    ) -> bool;
}

enum Event {
    Wake,
    Redraw,
    Reload,
    ImeAllowed(bool),
    Cursor(u32),
    Image(u64, Vec<u8>),
    Loaded(Fetched),
    Access(accesskit_winit::Event),
    SetTitle(String),
    SetFullscreen(bool),
    SetAlwaysOnTop(bool),
    SetDecorated(bool),
    SetVisible(bool),
    SetSize(u32, u32),
    FocusWindow,
}

impl From<accesskit_winit::Event> for Event {
    fn from(event: accesskit_winit::Event) -> Self {
        Self::Access(event)
    }
}

const _: fn() = send_sync::<EventLoopProxy<Event>>;

fn send_sync<T: Send + Sync>() {}

unsafe extern "C" fn wake(ctx: *mut c_void) {
    unsafe { post(ctx, Event::Wake) };
}

unsafe extern "C" fn request_redraw(ctx: *mut c_void) {
    unsafe { post(ctx, Event::Redraw) };
}

unsafe extern "C" fn set_ime_allowed(ctx: *mut c_void, allowed: bool) {
    unsafe { post(ctx, Event::ImeAllowed(allowed)) };
}

unsafe extern "C" fn set_cursor(ctx: *mut c_void, cursor: u32) {
    unsafe { post(ctx, Event::Cursor(cursor)) };
}

unsafe fn image_request(data: *const c_char, len: usize) -> Vec<u8> {
    if data.is_null() || len == 0 {
        return Vec::new();
    }
    unsafe { std::slice::from_raw_parts(data.cast::<u8>(), len.min(MAX_IMAGE_REQUEST)).to_vec() }
}

unsafe extern "C" fn request_image(ctx: *mut c_void, id: u64, data: *const c_char, len: usize) {
    unsafe { post(ctx, Event::Image(id, image_request(data, len))) };
}

unsafe extern "C" fn set_title(ctx: *mut c_void, data: *const c_char, len: usize) {
    if data.is_null() {
        return;
    }
    let slice = unsafe { std::slice::from_raw_parts(data.cast::<u8>(), len.min(512)) };
    let title = String::from_utf8_lossy(slice).into_owned();
    unsafe { post(ctx, Event::SetTitle(title)) };
}

unsafe extern "C" fn set_fullscreen(ctx: *mut c_void, enabled: bool) {
    unsafe { post(ctx, Event::SetFullscreen(enabled)) };
}

unsafe extern "C" fn set_always_on_top(ctx: *mut c_void, enabled: bool) {
    unsafe { post(ctx, Event::SetAlwaysOnTop(enabled)) };
}

unsafe extern "C" fn set_decorated(ctx: *mut c_void, enabled: bool) {
    unsafe { post(ctx, Event::SetDecorated(enabled)) };
}

unsafe extern "C" fn set_visible(ctx: *mut c_void, visible: bool) {
    unsafe { post(ctx, Event::SetVisible(visible)) };
}

unsafe extern "C" fn set_size(ctx: *mut c_void, width: u32, height: u32) {
    unsafe { post(ctx, Event::SetSize(width, height)) };
}

unsafe extern "C" fn focus_window(ctx: *mut c_void) {
    unsafe { post(ctx, Event::FocusWindow) };
}

unsafe fn post(ctx: *mut c_void, event: Event) {
    if !ctx.is_null()
        && let Some(proxy) = unsafe { ctx.cast::<EventLoopProxy<Event>>().as_ref() }
    {
        let _ = proxy.send_event(event);
    }
}

unsafe extern "C" fn collect_json(ctx: *mut c_void, utf8: *const c_char, len: usize) {
    if utf8.is_null() {
        return;
    }
    let out = unsafe { &mut *ctx.cast::<Vec<u8>>() };
    out.extend_from_slice(unsafe { std::slice::from_raw_parts(utf8.cast::<u8>(), len) });
}

unsafe fn accessibility_json(host: *const UnikitHost) -> Vec<u8> {
    let mut out = Vec::new();
    unsafe { unikit_host_accessibility_json(host, collect_json, (&mut out as *mut Vec<u8>).cast()) };
    out
}

fn cursor_icon(cursor: u32) -> Option<CursorIcon> {
    use CursorIcon::*;
    Some(match cursor {
        1 => Alias,
        2 => AllScroll,
        3 => Cell,
        4 => ColResize,
        5 => ContextMenu,
        6 => Copy,
        7 => Crosshair,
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
    })
}

fn dimension(value: std::result::Result<String, std::env::VarError>, default: u32) -> u32 {
    value
        .ok()
        .and_then(|value| value.parse().ok())
        .filter(|value| (1..=MAX_EDGE).contains(value))
        .unwrap_or(default)
}

fn window_size() -> LogicalSize<u32> {
    LogicalSize::new(
        dimension(std::env::var("UNIKIT_WINDOW_WIDTH"), 800),
        dimension(std::env::var("UNIKIT_WINDOW_HEIGHT"), 600),
    )
}

fn window_fixed(value: std::result::Result<String, std::env::VarError>) -> bool {
    matches!(value.as_deref(), Ok("1") | Ok("true"))
}

fn flag(name: &str) -> bool {
    std::env::var_os(name).is_some_and(|value| value == *OsStr::new("1"))
}

fn wayland(window: &Window) -> bool {
    matches!(window.display_handle().map(|handle| handle.as_raw()), Ok(RawDisplayHandle::Wayland(_)))
}

fn at_spi_available() -> bool {
    std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_some()
        && !std::env::var_os("NO_AT_BRIDGE").is_some_and(|value| value == *OsStr::new("1"))
}

fn surface_handle(window: &Window) -> Option<(u32, *mut c_void, usize)> {
    let valid = |kind: u32, display: *mut c_void, window: usize| {
        (!display.is_null() && window != 0).then_some((kind, display, window))
    };
    match (window.display_handle().ok()?.as_raw(), window.window_handle().ok()?.as_raw()) {
        (RawDisplayHandle::Xlib(display), RawWindowHandle::Xlib(handle)) => {
            valid(surface::XLIB, display.display?.as_ptr(), handle.window as usize)
        }
        (RawDisplayHandle::Xcb(display), RawWindowHandle::Xcb(handle)) => {
            valid(surface::XCB, display.connection?.as_ptr(), handle.window.get() as usize)
        }
        (RawDisplayHandle::Wayland(display), RawWindowHandle::Wayland(handle)) => {
            valid(surface::WAYLAND, display.display.as_ptr(), handle.surface.as_ptr() as usize)
        }
        _ => None,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Stamp {
    modified: Option<SystemTime>,
    len: u64,
    ino: u64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct ImeState {
    allowed: bool,
    ic_enabled: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ImeChange {
    platform: Option<bool>,
    clear: bool,
}

impl ImeState {
    fn set_allowed(&mut self, allowed: bool, wayland: bool) -> ImeChange {
        let clear = self.allowed && !allowed;
        self.allowed = allowed;
        let platform = if wayland {
            Some(allowed)
        } else if allowed && !self.ic_enabled {
            self.ic_enabled = true;
            Some(true)
        } else {
            None
        };
        ImeChange { platform, clear }
    }

    fn deliver(&self, event: Ime) -> Option<Ime> {
        self.allowed.then_some(event)
    }
}

fn stamp(path: &Path) -> Option<Stamp> {
    use std::os::unix::fs::MetadataExt;
    let info = std::fs::metadata(path).ok()?;
    Some(Stamp { modified: info.modified().ok(), len: info.len(), ino: info.ino() })
}

struct Watcher {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Watcher {
    fn spawn(bundle: &Path, proxy: EventLoopProxy<Event>) -> Option<Self> {
        flag("UNIKIT_DEV_RELOAD").then_some(())?;
        let path = bundle.join("app.bundle.js");
        let stop = Arc::new(AtomicBool::new(false));
        let thread = thread::Builder::new()
            .name("unikit-reload".into())
            .spawn({
                let stop = Arc::clone(&stop);
                move || poll(&path, &proxy, &stop)
            })
            .ok()?;
        Some(Self { stop, thread: Some(thread) })
    }
}

impl Drop for Watcher {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn poll(path: &Path, proxy: &EventLoopProxy<Event>, stop: &AtomicBool) {
    let mut last = stamp(path);
    let mut candidate = None;
    while !stop.load(Ordering::Acquire) {
        for _ in 0..8 {
            if stop.load(Ordering::Acquire) {
                return;
            }
            thread::sleep(Duration::from_millis(25));
        }
        let Some(current) = stamp(path) else {
            continue;
        };
        if Some(current) == last {
            candidate = None;
        } else if candidate == Some(current) {
            last = Some(current);
            candidate = None;
            let _ = proxy.send_event(Event::Reload);
        } else {
            candidate = Some(current);
        }
    }
}

struct App<D> {
    app: CString,
    bundle_dir: CString,
    storage: CString,
    title: String,
    size: LogicalSize<u32>,
    fixed: bool,
    callbacks: Box<UnikitHostCallbacks>,
    proxy: &'static EventLoopProxy<Event>,
    host: *mut UnikitHost,
    access: Option<Adapter>,
    access_revision: Option<u64>,
    gpu: bool,
    watcher: Option<Watcher>,
    surface: Option<Surface<Rc<Window>, Rc<Window>>>,
    window: Option<Rc<Window>>,
    images: Option<Images<D>>,
    frame: (u32, u32, f64),
    mouse: Option<PhysicalPosition<f64>>,
    down: bool,
    modifiers: ModifiersState,
    ime: ImeState,
    failure: Option<String>,
}

unsafe fn deliver(host: *mut UnikitHost, id: u64, bytes: Option<&[u8]>) {
    let (ptr, len) = bytes.map_or((std::ptr::null(), 0), |bytes| (bytes.as_ptr(), bytes.len()));
    unsafe { unikit_host_image_ready(host, id, ptr, len) };
}

impl<D: Fn(Fetched) + Clone + Send + 'static> App<D> {
    fn new(
        app: CString,
        bundle_dir: CString,
        storage: CString,
        proxy: &'static EventLoopProxy<Event>,
        images: Images<D>,
    ) -> Self {
        let title = std::env::var("UNIKIT_WINDOW_TITLE")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| app.to_string_lossy().into_owned());
        Self {
            title,
            app,
            bundle_dir,
            storage,
            size: window_size(),
            fixed: window_fixed(std::env::var("UNIKIT_WINDOW_FIXED")),
            callbacks: Box::new(UnikitHostCallbacks {
                wake: Some(wake),
                request_redraw: Some(request_redraw),
                set_ime_allowed: Some(set_ime_allowed),
                set_cursor: Some(set_cursor),
                request_image: Some(request_image),
                set_title: Some(set_title),
                set_fullscreen: Some(set_fullscreen),
                set_always_on_top: Some(set_always_on_top),
                set_decorated: Some(set_decorated),
                set_visible: Some(set_visible),
                set_size: Some(set_size),
                focus_window: Some(focus_window),
            }),
            proxy,
            host: std::ptr::null_mut(),
            access: None,
            access_revision: None,
            gpu: false,
            watcher: None,
            surface: None,
            window: None,
            images: Some(images),
            frame: (0, 0, 0.),
            mouse: None,
            down: false,
            modifiers: ModifiersState::empty(),
            ime: ImeState::default(),
            failure: None,
        }
    }

    fn open(&mut self, events: &ActiveEventLoop) -> Result<()> {
        let decorated = !matches!(std::env::var("UNIKIT_WINDOW_DECORATED").as_deref(), Ok("0") | Ok("false"));
        let mut attrs = Window::default_attributes()
            .with_title(self.title.clone())
            .with_inner_size(self.size)
            .with_resizable(!self.fixed)
            .with_decorations(decorated)
            .with_visible(false);
        if flag("UNIKIT_WINDOW_ALWAYS_ON_TOP") {
            attrs = attrs.with_window_level(WindowLevel::AlwaysOnTop);
        }
        if flag("UNIKIT_WINDOW_FULLSCREEN") {
            attrs = attrs.with_fullscreen(Some(Fullscreen::Borderless(None)));
        }
        let window = Rc::new(events.create_window(attrs)?);
        let size = window.inner_size();
        let scale = window.scale_factor();
        if size.width > MAX_EDGE
            || size.height > MAX_EDGE
            || u64::from(size.width) * u64::from(size.height) > MAX_PIXELS
        {
            return Err("Skia surface too large".into());
        }
        self.frame = (size.width, size.height, scale);
        let LogicalSize { width, height } = size.to_logical::<f32>(scale);
        let dark = window.theme() == Some(Theme::Dark);
        self.host = unsafe {
            unikit_host_create(
                self.app.as_ptr(),
                self.bundle_dir.as_ptr(),
                self.storage.as_ptr(),
                width,
                height,
                scale as f32,
                dark,
                &*self.callbacks,
                self.proxy as *const _ as *mut c_void,
            )
        };
        if self.host.is_null() {
            return Err("Cannot create the UniKit host".into());
        }
        self.gpu = surface_handle(&window).is_some_and(|(kind, display, id)| unsafe {
            unikit_host_attach_surface(self.host, kind, display, id)
        });
        if let Some(rate) = window.current_monitor().and_then(|m| m.refresh_rate_millihertz()) {
            unsafe { unikit_host_set_refresh_rate(self.host, rate) };
        }
        if at_spi_available() {
            self.access = Some(Adapter::with_event_loop_proxy(
                events,
                &window,
                self.proxy.clone(),
            ));
        }
        self.window = Some(window.clone());
        window.set_visible(true);
        Ok(())
    }

    fn destroy(&mut self) {
        if !self.host.is_null() {
            unsafe { unikit_host_attach_surface(self.host, surface::DETACH, std::ptr::null_mut(), 0) };
            unsafe { unikit_host_destroy(self.host) };
            self.host = std::ptr::null_mut();
        }
        self.gpu = false;
        self.watcher = None;
        self.access = None;
    }

    fn pointer(&self, phase: u32, position: PhysicalPosition<f64>) {
        let position = position.to_logical::<f32>(self.frame.2);
        unsafe {
            unikit_host_pointer_modifiers(self.host, self.modifiers.shift_key());
            unikit_host_pointer(self.host, phase, position.x, position.y);
        }
    }

    fn cancel(&mut self) {
        if self.down
            && let Some(position) = self.mouse
        {
            self.down = false;
            self.pointer(phase::CANCEL, position);
        }
    }

    fn leave(&mut self) {
        let Some(position) = self.mouse.take() else {
            return;
        };
        if self.down {
            self.down = false;
            self.pointer(phase::CANCEL, position);
        }
        self.pointer(phase::LEAVE, position);
    }

    fn key(&self, key: &str, text: &str, shift: bool, ime: bool) {
        unsafe {
            unikit_host_key(
                self.host,
                key.as_ptr().cast(),
                key.len(),
                text.as_ptr().cast(),
                text.len(),
                shift,
                ime,
            )
        };
    }

    fn reload(&mut self) {
        if unsafe { unikit_host_reload(self.host) } {
            self.access_revision = None;
            if let Some(window) = &self.window {
                window.request_redraw();
            }
        }
    }

    fn toggle_resizable(&mut self) {
        self.fixed = !self.fixed;
        if let Some(window) = &self.window {
            window.set_resizable(!self.fixed);
            if self.fixed {
                let _ = window.request_inner_size(self.size);
            }
        }
    }

    fn key_event(&mut self, event: KeyEvent) {
        if self.modifiers.super_key() {
            return;
        }
        if self.modifiers.control_key() && !self.modifiers.alt_key() {
            let shift = self.modifiers.shift_key();
            match &event.logical_key {
                Key::Character(c) => {
                    let action = match c.to_ascii_lowercase().as_str() {
                        "a" => "SelectAll",
                        "c" => "Copy",
                        "x" => "Cut",
                        "v" => "Paste",
                        "z" => if shift { "Redo" } else { "Undo" },
                        "y" => "Redo",
                        "r" => return self.reload(),
                        "l" if shift => return self.toggle_resizable(),
                        _ => return,
                    };
                    return self.key(action, "", false, false);
                }
                Key::Named(name) => {
                    let action = match format!("{name:?}").as_str() {
                        "ArrowLeft" => "WordLeft",
                        "ArrowRight" => "WordRight",
                        "Backspace" => "WordBackspace",
                        "Delete" => "WordDelete",
                        _ => return,
                    };
                    return self.key(action, "", shift, false);
                }
                _ => return,
            }
        }
        let key = match event.logical_key {
            Key::Named(name) => format!("{name:?}"),
            Key::Character(c) => c.to_string(),
            _ => String::new(),
        };
        let text = event.text.as_deref().unwrap_or_default();
        self.key(&key, text, self.modifiers.shift_key(), false);
    }

    fn preedit(&self, text: &str) {
        let (ptr, len) = if text.is_empty() {
            (c"".as_ptr(), 0)
        } else {
            (text.as_ptr().cast(), text.len())
        };
        unsafe { unikit_host_preedit(self.host, ptr, len) };
    }

    fn wheel(&self, position: PhysicalPosition<f64>, delta: MouseScrollDelta) {
        let scale = self.frame.2;
        let position = position.to_logical::<f64>(scale);
        let (dx, dy) = match delta {
            MouseScrollDelta::LineDelta(x, y) => (-f64::from(x) * 32., -f64::from(y) * 32.),
            MouseScrollDelta::PixelDelta(d) => (-d.x / scale, -d.y / scale),
        };
        unsafe {
            unikit_host_wheel(
                self.host,
                position.x as f32,
                position.y as f32,
                dx as f32,
                dy as f32,
            )
        };
    }

    fn resize(&mut self) -> Result<()> {
        let Some(window) = self.window.as_ref() else {
            return Ok(());
        };
        let size = window.inner_size();
        let scale = window.scale_factor();
        let (w, h) = (size.width, size.height);
        if w == 0 || h == 0 || self.frame == (w, h, scale) {
            return Ok(());
        }
        if w > MAX_EDGE || h > MAX_EDGE || u64::from(w) * u64::from(h) > MAX_PIXELS {
            return Err("Skia surface too large".into());
        }
        self.frame = (w, h, scale);
        let LogicalSize { width, height } = size.to_logical::<f32>(scale);
        unsafe { unikit_host_resize(self.host, width, height, scale as f32) };
        Ok(())
    }

    fn draw(&mut self) -> Result<()> {
        let (w, h, scale) = self.frame;
        if w == 0 || h == 0 {
            return Ok(());
        }
        if self.gpu && unsafe { unikit_host_present_gpu(self.host, w, h, scale as f32) } {
            self.surface = None;
            return Ok(());
        }
        let window = self.window.as_ref().ok_or("Window unavailable")?;
        if self.surface.is_none() {
            let context = Context::new(window.clone())?;
            self.surface = Some(Surface::new(&context, window.clone())?);
        }
        let surface = self.surface.as_mut().ok_or("Window unavailable")?;
        surface.resize(
            NonZeroU32::new(w).ok_or("Invalid window width")?,
            NonZeroU32::new(h).ok_or("Invalid window height")?,
        )?;
        let mut buffer = surface.buffer_mut()?;
        let rendered =
            unsafe { unikit_host_render_xrgb(self.host, buffer.as_mut_ptr(), w, h, scale as f32) };
        if rendered {
            buffer.present()?;
        }
        Ok(())
    }

    fn access_event(&mut self, event: accesskit_winit::Event) {
        if self.window.as_ref().is_none_or(|window| window.id() != event.window_id) {
            return;
        }
        match event.window_event {
            accesskit_winit::WindowEvent::ActionRequested(request)
                if request.target_tree == accesskit::TreeId::ROOT =>
            {
                let action = match request.action {
                    Action::Focus => access_action::FOCUS,
                    Action::Click => access_action::CLICK,
                    _ => return,
                };
                if unsafe { unikit_host_accessibility_action(self.host, request.target_node.0, action) }
                    && let Some(window) = &self.window
                {
                    window.request_redraw();
                }
            }
            accesskit_winit::WindowEvent::InitialTreeRequested => {
                self.access_revision = None;
                if let Some(window) = &self.window {
                    window.request_redraw();
                }
            }
            accesskit_winit::WindowEvent::AccessibilityDeactivated => self.access_revision = None,
            accesskit_winit::WindowEvent::ActionRequested(_) => {}
        }
    }

    fn sync_accessibility(&mut self) {
        let revision = unsafe { unikit_host_accessibility_revision(self.host) };
        if self.access_revision == Some(revision) {
            return;
        }
        self.access_revision = Some(revision);
        let host = self.host;
        if let Some(adapter) = &mut self.access {
            adapter.update_if_active(|| {
                access::tree(&unsafe { accessibility_json(host) }).unwrap_or_else(access::empty)
            });
        }
    }

    fn window_event(&mut self, event: WindowEvent) -> Result<()> {
        if self.host.is_null() {
            return Ok(());
        }
        if let (Some(adapter), Some(window)) = (&mut self.access, &self.window) {
            adapter.process_event(window, &event);
        }
        match event {
            WindowEvent::RedrawRequested => return self.draw(),
            WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
                return self.resize();
            }
            WindowEvent::ThemeChanged(theme) => unsafe {
                unikit_host_appearance(self.host, theme == Theme::Dark)
            },
            WindowEvent::Focused(active) => {
                if !active {
                    self.cancel();
                    self.modifiers = ModifiersState::empty();
                    unsafe { unikit_host_pointer_modifiers(self.host, false) };
                }
                unsafe { unikit_host_focus(self.host, active) }
            }
            WindowEvent::ModifiersChanged(modifiers) => {
                self.modifiers = modifiers.state();
                unsafe { unikit_host_pointer_modifiers(self.host, self.modifiers.shift_key()) };
            }
            WindowEvent::Ime(event) => match self.ime.deliver(event) {
                Some(Ime::Preedit(text, _)) => self.preedit(&text),
                Some(Ime::Commit(text)) => self.key("", &text, false, true),
                Some(Ime::Disabled) => self.preedit(""),
                _ => {}
            },
            WindowEvent::KeyboardInput {
                event,
                is_synthetic: false,
                ..
            } if event.state.is_pressed() => self.key_event(event),
            WindowEvent::CursorMoved { position, .. } => {
                self.mouse = Some(position);
                self.pointer(phase::MOVE, position);
            }
            WindowEvent::CursorLeft { .. } => self.leave(),
            WindowEvent::MouseInput {
                button: MouseButton::Left,
                state,
                ..
            } if self.mouse.is_some() && self.down != state.is_pressed() => {
                self.down = state.is_pressed();
                if let Some(position) = self.mouse {
                    self.pointer(if self.down { phase::DOWN } else { phase::UP }, position);
                }
            }
            WindowEvent::MouseWheel { delta, .. } => {
                if let Some(position) = self.mouse {
                    self.wheel(position, delta);
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn handle(&mut self, event: Event) {
        let host = self.host;
        match event {
            Event::Wake => {}
            Event::Redraw => {
                if let Some(window) = &self.window {
                    window.request_redraw();
                }
            }
            Event::Reload => self.reload(),
            Event::ImeAllowed(allowed) => {
                let wayland = self.window.as_ref().is_some_and(|window| wayland(window));
                let change = self.ime.set_allowed(allowed, wayland);
                if change.clear {
                    self.preedit("");
                }
                if let (Some(allowed), Some(window)) = (change.platform, &self.window) {
                    window.set_ime_allowed(allowed);
                }
            }
            Event::Cursor(cursor) => {
                if let Some(window) = &self.window {
                    if let Some(icon) = cursor_icon(cursor) {
                        window.set_cursor_visible(true);
                        window.set_cursor(icon);
                    } else {
                        window.set_cursor_visible(false);
                    }
                }
            }
            Event::Image(id, wire) => {
                if let Some(images) = self.images.as_mut() {
                    if let Some(request) = ImageFetch::decode(&wire) {
                        images.request_image(id, request, &mut |user, bytes| unsafe {
                            deliver(host, user, bytes)
                        });
                    }
                }
            }
            Event::Loaded((id, bytes)) => {
                if let Some(images) = self.images.as_mut() {
                    images.finish(id, bytes, &mut |user, bytes| unsafe {
                        deliver(host, user, bytes)
                    });
                }
            }
            Event::Access(event) => self.access_event(event),
            Event::SetTitle(title) => {
                self.title = title;
                if let Some(window) = &self.window {
                    window.set_title(&self.title);
                }
            }
            Event::SetFullscreen(enabled) => {
                if let Some(window) = &self.window {
                    window.set_fullscreen(enabled.then_some(Fullscreen::Borderless(None)));
                }
            }
            Event::SetAlwaysOnTop(enabled) => {
                if let Some(window) = &self.window {
                    window.set_window_level(if enabled {
                        WindowLevel::AlwaysOnTop
                    } else {
                        WindowLevel::Normal
                    });
                }
            }
            Event::SetDecorated(enabled) => {
                if let Some(window) = &self.window {
                    window.set_decorations(enabled);
                }
            }
            Event::SetVisible(visible) => {
                if let Some(window) = &self.window {
                    window.set_visible(visible);
                }
            }
            Event::SetSize(width, height) => {
                let w = width.clamp(100, MAX_EDGE);
                let h = height.clamp(100, MAX_EDGE);
                if let Some(window) = &self.window {
                    let _ = window.request_inner_size(LogicalSize::new(w, h));
                }
            }
            Event::FocusWindow => {
                if let Some(window) = &self.window {
                    window.focus_window();
                }
            }
        }
    }

    fn fail(&mut self, events: &ActiveEventLoop, err: Box<dyn std::error::Error>) {
        self.failure.get_or_insert_with(|| err.to_string());
        events.exit();
    }
}

impl<D: Fn(Fetched) + Clone + Send + 'static> ApplicationHandler<Event> for App<D> {
    fn resumed(&mut self, events: &ActiveEventLoop) {
        if self.host.is_null()
            && let Err(err) = self.open(events)
        {
            self.fail(events, err);
        }
    }

    fn window_event(&mut self, events: &ActiveEventLoop, _: WindowId, event: WindowEvent) {
        if matches!(event, WindowEvent::CloseRequested | WindowEvent::Destroyed) {
            if let (Some(adapter), Some(window)) = (&mut self.access, &self.window) {
                adapter.process_event(window, &event);
            }
            events.exit();
        } else if let Err(err) = self.window_event(event) {
            self.fail(events, err);
        }
    }

    fn user_event(&mut self, _: &ActiveEventLoop, event: Event) {
        self.handle(event);
    }

    fn about_to_wait(&mut self, events: &ActiveEventLoop) {
        if self.host.is_null() {
            return;
        }
        unsafe { unikit_host_drain(self.host) };
        let mut deadline = unsafe { unikit_host_next_deadline_ms(self.host) };
        if deadline == 0 {
            unsafe { unikit_host_tick(self.host) };
            deadline = unsafe { unikit_host_next_deadline_ms(self.host) };
        }
        self.sync_accessibility();
        if unsafe { unikit_host_needs_redraw(self.host) }
            && let Some(window) = &self.window
        {
            window.request_redraw();
        }
        events.set_control_flow(match deadline {
            0 => ControlFlow::Poll,
            deadline if deadline > 0 => {
                ControlFlow::WaitUntil(Instant::now() + Duration::from_millis(deadline as u64))
            }
            _ => ControlFlow::Wait,
        });
    }

    fn exiting(&mut self, _: &ActiveEventLoop) {
        self.destroy();
    }
}

fn prepare_storage(file: &Path) -> Result<()> {
    use std::fs::{DirBuilder, OpenOptions, symlink_metadata};
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
    let uid = rustix::process::getuid().as_raw();
    let root = file
        .parent()
        .filter(|dir| dir.is_absolute() && dir.parent().is_some())
        .ok_or("Invalid storage path")?;
    for path in root
        .ancestors()
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .skip(1)
    {
        if let Err(err) = DirBuilder::new().mode(0o700).create(path)
            && err.kind() != std::io::ErrorKind::AlreadyExists
        {
            return Err(err.into());
        }
        let info = symlink_metadata(path)?;
        let unsafe_parent = (info.uid() != uid && info.uid() != 0)
            || (info.mode() & 0o022 != 0 && info.mode() & 0o1000 == 0);
        if !info.is_dir()
            || unsafe_parent
            || (path == root && (info.uid() != uid || info.mode() & 0o077 != 0))
        {
            return Err("Invalid storage directory".into());
        }
    }
    let db = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(
            rustix::fs::OFlags::NOFOLLOW.bits() as i32 | rustix::fs::OFlags::NONBLOCK.bits() as i32,
        )
        .open(file)?;
    let info = db.metadata()?;
    if !info.is_file() || info.nlink() != 1 || info.uid() != uid {
        return Err("Invalid storage file".into());
    }
    if info.mode() & 0o077 != 0 {
        db.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

unsafe fn text(value: *const c_char) -> Result<CString> {
    if value.is_null() {
        return Err("Missing window argument".into());
    }
    Ok(unsafe { CStr::from_ptr(value) }.to_owned())
}

fn start(app: *const c_char, bundle_dir: *const c_char, storage_path: *const c_char) -> Result<()> {
    let app = unsafe { text(app)? };
    let bundle_dir = unsafe { text(bundle_dir)? };
    let storage = unsafe { text(storage_path)? };
    prepare_storage(&PathBuf::from(std::ffi::OsStr::from_bytes(
        storage.as_bytes(),
    )))?;
    let events = EventLoop::with_user_event().build()?;
    let proxy: &'static EventLoopProxy<Event> = Box::leak(Box::new(events.create_proxy()));
    let dispatch = {
        let proxy = proxy.clone();
        move |fetched: Fetched| {
            let _ = proxy.send_event(Event::Loaded(fetched));
        }
    };
    let mut app = App::new(app, bundle_dir, storage, proxy, Images::new(dispatch));
    app.watcher = Watcher::spawn(
        Path::new(std::ffi::OsStr::from_bytes(app.bundle_dir.as_bytes())),
        proxy.clone(),
    );
    let result = events.run_app(&mut app);
    app.destroy();
    result?;
    match app.failure {
        Some(error) => Err(error.into()),
        None => Ok(()),
    }
}

pub(super) unsafe fn run(
    app: *const c_char,
    bundle_dir: *const c_char,
    storage_path: *const c_char,
) -> c_int {
    match catch_unwind(AssertUnwindSafe(|| start(app, bundle_dir, storage_path))) {
        Ok(Ok(())) => 0,
        Ok(Err(err)) => {
            eprintln!("unikit-skia-window: {err}");
            1
        }
        Err(_) => 1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cursor_values_map_to_the_rn_cursor_enum() {
        use CursorIcon::*;
        let icons = [
            Default,
            Alias,
            AllScroll,
            Cell,
            ColResize,
            ContextMenu,
            Copy,
            Crosshair,
            Default,
            EResize,
            EwResize,
            Grab,
            Grabbing,
            Help,
            Move,
            NeResize,
            NeswResize,
            NResize,
            NsResize,
            NwResize,
            NwseResize,
            NoDrop,
            Pointer,
            NotAllowed,
            Pointer,
            Progress,
            RowResize,
            SResize,
            SeResize,
            SwResize,
            Text,
            Default,
            WResize,
            Wait,
            ZoomIn,
            ZoomOut,
        ];
        let mapped: Vec<_> = (0..=35)
            .map(|value| cursor_icon(value).unwrap_or(Pointer))
            .collect();
        assert_eq!(mapped, icons);
        assert_eq!(cursor_icon(22), None);
        assert_eq!(cursor_icon(36), Some(Default));
        assert_eq!(cursor_icon(u32::MAX), Some(Default));
    }

    #[test]
    fn window_dimensions_come_from_the_environment_within_bounds() {
        let value = |v: &str| Ok(v.to_owned());
        assert_eq!(dimension(value("640"), 800), 640);
        assert_eq!(dimension(value("16384"), 800), 16384);
        for invalid in ["", "0", "16385", "-1", "1.5", "abc"] {
            assert_eq!(dimension(value(invalid), 800), 800, "{invalid}");
        }
        assert_eq!(dimension(Err(std::env::VarError::NotPresent), 600), 600);
        assert_eq!(
            dimension(Err(std::env::VarError::NotUnicode("x".into())), 600),
            600
        );
        assert!(window_fixed(Ok("1".into())));
        assert!(window_fixed(Ok("true".into())));
        assert!(!window_fixed(Ok("0".into())));
        assert!(!window_fixed(Err(std::env::VarError::NotPresent)));
    }

    #[test]
    fn image_requests_are_capped_and_decode_options() {
        let long = vec![b'a'; MAX_IMAGE_REQUEST * 2];
        assert!(unsafe { image_request(std::ptr::null(), 5) }.is_empty());
        assert_eq!(
            unsafe { image_request(long.as_ptr().cast(), long.len()) }.len(),
            MAX_IMAGE_REQUEST
        );
        let mut wire = Vec::new();
        for value in ["https://example.com/a.png", "POST", "body"] {
            wire.extend_from_slice(&(value.len() as u32).to_ne_bytes());
            wire.extend_from_slice(value.as_bytes());
        }
        wire.extend_from_slice(&2u32.to_ne_bytes());
        for value in ["X-Test", "ok", "X-Other", "two"] {
            wire.extend_from_slice(&(value.len() as u32).to_ne_bytes());
            wire.extend_from_slice(value.as_bytes());
        }
        let request = ImageFetch::decode(&wire).unwrap();
        assert_eq!(request.method, "POST");
        assert_eq!(request.body, "body");
        assert_eq!(request.headers, vec![
            ("X-Test".into(), "ok".into()),
            ("X-Other".into(), "two".into())
        ]);
        assert!(ImageFetch::decode(&wire[..wire.len() - 1]).is_none());
    }

    #[test]
    fn bundle_stamps_change_only_when_the_file_is_replaced_or_rewritten() {
        let dir = std::env::temp_dir().join(format!("unikit-stamp-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("app.bundle.js");
        let _ = std::fs::remove_file(&path);
        assert_eq!(stamp(&path).map(|stamp| stamp.ino), None);
        std::fs::write(&path, b"first").unwrap();
        let before = stamp(&path).unwrap();
        assert_eq!(before.len, 5);
        assert_eq!(stamp(&path), Some(before));
        let next = dir.join("next.bundle.js");
        std::fs::write(&next, b"second!").unwrap();
        std::fs::rename(&next, &path).unwrap();
        let after = stamp(&path).unwrap();
        assert_eq!(after.len, 7);
        assert_ne!(after.ino, before.ino);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn ime_transitions_disable_the_wayland_text_input_but_never_destroy_the_x11_ic() {
        let (on, off) = (ImeChange { platform: Some(true), clear: false }, ImeChange { platform: Some(false), clear: true });
        let (clear, keep) = (ImeChange { platform: None, clear: true }, ImeChange { platform: None, clear: false });
        let mut wayland = ImeState::default();
        assert_eq!(wayland.set_allowed(true, true), on);
        assert_eq!(wayland.set_allowed(false, true), off);
        assert_eq!(wayland.set_allowed(false, true), ImeChange { platform: Some(false), clear: false });
        assert_eq!(wayland.set_allowed(true, true), on);
        let mut x11 = ImeState::default();
        assert_eq!(x11.set_allowed(false, false), keep);
        assert_eq!(x11.set_allowed(true, false), on);
        assert_eq!(x11.set_allowed(false, false), clear);
        assert_eq!(x11.set_allowed(true, false), keep);
        assert_eq!(x11.set_allowed(false, false), clear);
        assert_eq!((x11.allowed, x11.ic_enabled), (false, true));
    }

    #[test]
    fn ime_events_never_pass_a_closed_gate() {
        let events = || [Ime::Enabled, Ime::Disabled, Ime::Preedit("한".into(), None), Ime::Commit("글".into())];
        for event in events() {
            assert!(ImeState::default().deliver(event).is_none());
        }
        let open = ImeState { allowed: true, ic_enabled: true };
        for event in events() {
            assert_eq!(open.deliver(event.clone()), Some(event));
        }
    }
}
