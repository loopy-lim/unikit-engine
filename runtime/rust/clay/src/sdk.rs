#[cfg(feature = "standalone")]
#[path = "motion.rs"]
mod motion;
use crate::{Event, Result, dispatch};
use libloading::Library;
use std::ffi::{CString, c_char, c_void};
use std::ptr::null_mut;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
#[cfg(feature = "standalone")]
use unicode_segmentation::UnicodeSegmentation;

type Ptr = *mut c_void;
type Str = *const c_char;
type Callback = extern "C" fn(Ptr, Ptr) -> Ptr;

#[repr(C)]
#[derive(Clone, Copy, Eq, PartialEq, Ord, PartialOrd)]
pub struct Task {
    runner: usize,
    id: u64,
}

#[cfg(feature = "standalone")]
#[repr(C)]
#[derive(Default)]
struct Pointer {
    size: usize,
    phase: i32,
    timestamp: usize,
    x: f64,
    y: f64,
    device: i32,
    signal: i32,
    dx: f64,
    dy: f64,
    kind: i32,
    buttons: i64,
    pan_x: f64,
    pan_y: f64,
    scale: f64,
    rotation: f64,
    precise: usize,
}

#[cfg(feature = "standalone")]
#[repr(C)]
struct Key {
    size: usize,
    timestamp: f64,
    kind: i32,
    physical: u64,
    logical: u64,
    character: Str,
    synthesized: bool,
}

#[cfg(any(target_os = "linux", target_os = "android"))]
#[repr(C)]
struct Runner {
    size: usize,
    data: Ptr,
    current: extern "C" fn(Ptr) -> bool,
    post: extern "C" fn(Task, u64, Ptr),
}

macro_rules! api {
    ($($(#[$attr:meta])* $name:ident: ($($arg:ty),*) $(-> $ret:ty)?;)*) => {
        struct Api {
            _library: Library,
            path: std::path::PathBuf,
            owner: std::thread::ThreadId,
            $($(#[$attr])* $name: unsafe extern "C" fn($($arg),*) $(-> $ret)?,)*
        }
        impl Api {
            fn open(path: &std::path::Path) -> Result<Self> {
                unsafe {
                    let lib = Library::new(path)?;
                    Ok(Self {
                        $($(#[$attr])* $name: *lib.get(concat!(stringify!($name), "\0").as_bytes())?,)*
                        _library: lib,
                        path: path.to_owned(),
                        owner: std::thread::current().id(),
                    })
                }
            }
        }
    };
}

api! {
    lynx_log_init: (extern "C" fn(i32, Str, Str));
    lynx_windowless_renderer_create_with_finalizer: (i32, Ptr, Option<extern "C" fn(Ptr, Ptr)>) -> Ptr;
    lynx_windowless_renderer_bind_on_software_present: (Ptr, extern "C" fn(Ptr, *const u8, usize, usize) -> bool);
    lynx_windowless_renderer_bind_on_post_task: (Ptr, extern "C" fn(Ptr, Task, u64));
    #[cfg(feature = "standalone")]
    lynx_windowless_renderer_send_pointer_event: (Ptr, *mut Pointer);
    #[cfg(feature = "standalone")]
    lynx_windowless_renderer_send_key_event: (Ptr, *mut Key);
    #[cfg(feature = "standalone")]
    lynx_windowless_renderer_bind_show_text_input: (Ptr, extern "C" fn(Ptr, bool));
    lynx_windowless_renderer_run_task: (Ptr, Task);
    lynx_windowless_renderer_release: (Ptr);
    #[cfg(any(target_os = "linux", target_os = "android"))]
    lynx_windowless_set_global_ui_task_runner: (&Runner) -> bool;
    #[cfg(any(target_os = "linux", target_os = "android"))]
    lynx_windowless_run_ui_task: (Task) -> bool;
    lynx_view_builder_create: () -> Ptr;
    lynx_view_builder_set_frame: (Ptr, &f32, &f32, &f32, &f32);
    lynx_view_builder_set_screen_size: (Ptr, &f32, &f32, &f32);
    lynx_view_builder_set_enable_js_runtime: (Ptr, bool);
    lynx_view_builder_set_icu_data_path: (Ptr, Str);
    lynx_view_builder_set_windowless_renderer: (Ptr, Ptr);
    lynx_view_builder_register_native_module: (Ptr, Str, extern "C" fn(Ptr, Ptr, Str, Ptr) -> Ptr, Ptr);
    lynx_view_builder_release: (Ptr);
    lynx_view_client_create: (Ptr) -> Ptr;
    lynx_view_client_bind_on_received_error: (Ptr, extern "C" fn(Ptr, i32, Str));
    lynx_view_client_release: (Ptr);
    lynx_view_add_client: (Ptr, Ptr);
    lynx_view_create: (Ptr, Ptr) -> Ptr;
    lynx_view_release: (Ptr);
    lynx_view_set_frame: (Ptr, &f32, &f32, &f32, &f32);
    lynx_view_update_screen_metrics: (Ptr, &f32, &f32, &f32);
    lynx_view_load_lynx_ml: (Ptr, Str, Str, Ptr);
    lynx_view_update_data: (Ptr, Ptr);
    lynx_template_data_create_from_json: (Str) -> Ptr;
    lynx_template_data_release: (Ptr);
    lynx_update_meta_create: () -> Ptr;
    lynx_update_meta_set_update_data: (Ptr, Ptr);
    lynx_update_meta_release: (Ptr);
    napi_create_function_weak: (Ptr, Str, usize, Callback, Ptr, *mut Ptr) -> i32;
    #[cfg(feature = "standalone")]
    napi_create_uint32_weak: (Ptr, u32, *mut Ptr) -> i32;
    napi_set_named_property_weak: (Ptr, Ptr, Str, Ptr) -> i32;
    napi_get_cb_info_weak: (Ptr, Ptr, *mut usize, *mut Ptr, *mut Ptr, *mut Ptr) -> i32;
    napi_get_value_string_utf8_weak: (Ptr, Ptr, *mut c_char, usize, *mut usize) -> i32;
}

static API: OnceLock<Api> = OnceLock::new();
static FRAME: Mutex<Option<Frame>> = Mutex::new(None);

pub struct Frame {
    pub width: usize,
    pub height: usize,
    pub pixels: Vec<u32>,
}

pub fn take_frame() -> Option<Frame> {
    FRAME.lock().ok()?.take()
}

extern "C" fn present(_: Ptr, bytes: *const u8, stride: usize, height: usize) -> bool {
    if bytes.is_null()
        || stride == 0
        || stride > 65536
        || !stride.is_multiple_of(4)
        || height == 0
        || height > 16384
        || stride * height > 64 * 1024 * 1024
    {
        return false;
    }
    let data = unsafe { std::slice::from_raw_parts(bytes, stride * height) };
    let pixels = data
        .as_chunks::<4>()
        .0
        .iter()
        .map(|&[r, g, b, a]| {
            #[cfg(not(any(target_vendor = "apple", target_os = "android")))]
            let (r, b) = (b, r);
            if a == 255 {
                return u32::from_be_bytes([0, r, g, b]);
            }
            let white = 255 - a;
            u32::from_be_bytes([
                0,
                r.saturating_add(white),
                g.saturating_add(white),
                b.saturating_add(white),
            ])
        })
        .collect();
    let Ok(mut frame) = FRAME.lock() else {
        return false;
    };
    let notify = frame
        .replace(Frame {
            width: stride / 4,
            height,
            pixels,
        })
        .is_none();
    drop(frame);
    if notify {
        dispatch(Event::Frame);
    }
    true
}

#[cfg(feature = "standalone")]
extern "C" fn keyboard(_: Ptr, show: bool) {
    dispatch(Event::Keyboard(show));
}

extern "C" fn post(_: Ptr, task: Task, nanos: u64) {
    if let Some(deadline) = Instant::now().checked_add(Duration::from_nanos(nanos)) {
        dispatch(Event::Task(deadline, task));
    }
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn install_ui_runner(api: &Api) -> Result<()> {
    static MAIN: OnceLock<std::thread::ThreadId> = OnceLock::new();
    MAIN.get_or_init(|| std::thread::current().id());
    extern "C" fn current(_: Ptr) -> bool {
        MAIN.get() == Some(&std::thread::current().id())
    }
    extern "C" fn schedule(task: Task, target: u64, _: Ptr) {
        let now = rustix::time::clock_gettime(rustix::time::ClockId::Monotonic);
        post(
            null_mut(),
            task,
            target.saturating_sub(now.tv_sec as u64 * 1_000_000_000 + now.tv_nsec as u64),
        );
    }
    let runner = Runner {
        size: size_of::<Runner>(),
        data: null_mut(),
        current,
        post: schedule,
    };
    if !unsafe { (api.lynx_windowless_set_global_ui_task_runner)(&runner) } {
        return Err("Could not install Lynx UI task runner".into());
    }
    Ok(())
}

extern "C" fn log(level: i32, _: Str, message: Str) {
    if level >= 3 && !message.is_null() && std::env::var_os("UNIKIT_CLAY_TRACE").is_some() {
        eprintln!(
            "{}",
            unsafe { std::ffi::CStr::from_ptr(message) }.to_string_lossy()
        );
    }
}

extern "C" fn error(_: Ptr, code: i32, message: Str) {
    log(4, null_mut(), message);
    dispatch(Event::Failure(format!("Lynx engine error {code}")));
}

extern "C" fn module(env: Ptr, exports: Ptr, _: Str, _: Ptr) -> Ptr {
    let Some(api) = API.get() else {
        return null_mut();
    };
    let mut function = null_mut();
    unsafe {
        if (api.napi_create_function_weak)(
            env,
            c"send".as_ptr(),
            4,
            send,
            null_mut(),
            &mut function,
        ) != 0
            || (api.napi_set_named_property_weak)(env, exports, c"send".as_ptr(), function) != 0
        {
            dispatch(Event::Failure("Cannot install Clay event bridge".into()));
            return null_mut();
        }
    }
    exports
}

extern "C" fn send(env: Ptr, info: Ptr) -> Ptr {
    let Some(api) = API.get() else {
        return null_mut();
    };
    let (mut arg, mut argc, mut size) = (null_mut(), 1, 0);
    let message = unsafe {
        if (api.napi_get_cb_info_weak)(env, info, &mut argc, &mut arg, null_mut(), null_mut()) != 0
            || argc != 1
            || (api.napi_get_value_string_utf8_weak)(env, arg, null_mut(), 0, &mut size) != 0
            || size > crate::LIMIT
        {
            dispatch(Event::Failure("Invalid Clay event".into()));
            return null_mut();
        }
        let mut bytes = vec![0u8; size + 1];
        if (api.napi_get_value_string_utf8_weak)(
            env,
            arg,
            bytes.as_mut_ptr().cast(),
            bytes.len(),
            &mut size,
        ) != 0
            || size >= bytes.len()
        {
            dispatch(Event::Failure("Cannot read Clay event".into()));
            return null_mut();
        }
        serde_json::from_slice::<serde_json::Value>(&bytes[..size])
    };
    dispatch(match message {
        #[cfg(feature = "standalone")]
        Ok(message) if message["type"] == "grapheme" => {
            let text = message["text"].as_str().unwrap_or_default();
            let mut clusters = text.graphemes(true);
            let cluster = if message["backward"] == true {
                clusters.next_back()
            } else {
                clusters.next()
            };
            let length = cluster.unwrap_or_default().encode_utf16().count() as u32;
            let mut result = null_mut();
            if unsafe { (api.napi_create_uint32_weak)(env, length, &mut result) } == 0 {
                return result;
            }
            Event::Failure("Cannot return Clay grapheme length".into())
        }
        Ok(message) => Event::Output(message),
        Err(_) => Event::Failure("Invalid Clay event JSON".into()),
    });
    null_mut()
}

pub struct View {
    api: &'static Api,
    renderer: Ptr,
    view: Ptr,
    client: Ptr,
    loaded: bool,
    #[cfg(feature = "standalone")]
    input: Interaction,
}

#[cfg(feature = "standalone")]
struct Interaction {
    pointer_events: bool,
    contact: bool,
    motion: motion::Motion,
    svg_deadline: Option<Instant>,
    start: Instant,
}

impl View {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    pub fn new(width: f32, height: f32, scale: f32) -> Result<Self> {
        let library = std::path::PathBuf::from(
            std::env::var_os("UNIKIT_CLAY_LIBRARY").ok_or("Missing Lynx SDK library")?,
        );
        Self::open(
            width,
            height,
            scale,
            &library,
            &std::env::var("UNIKIT_CLAY_ICU")?,
        )
    }

    pub fn open(
        width: f32,
        height: f32,
        scale: f32,
        library: &std::path::Path,
        icu: &str,
    ) -> Result<Self> {
        let icu = CString::new(icu)?;
        if !library.is_absolute() {
            return Err("Expected absolute Lynx SDK path".into());
        }
        if API.get().is_none() {
            let api = Api::open(library)?;
            unsafe { (api.lynx_log_init)(log) };
            #[cfg(any(target_os = "linux", target_os = "android"))]
            install_ui_runner(&api)?;
            API.set(api).map_err(|_| "Concurrent Clay initialization")?;
        }
        let api = API.get().unwrap();
        if api.owner != std::thread::current().id() || api.path != library {
            return Err("Clay requires its original host thread and SDK".into());
        }
        unsafe {
            let renderer =
                (api.lynx_windowless_renderer_create_with_finalizer)(0, null_mut(), None);
            if renderer.is_null() {
                return Err("Clay renderer unavailable".into());
            }
            let mut result = Self {
                api,
                renderer,
                view: null_mut(),
                client: null_mut(),
                loaded: false,
                #[cfg(feature = "standalone")]
                input: Interaction {
                    pointer_events: false,
                    contact: false,
                    motion: motion::Motion::default(),
                    svg_deadline: None,
                    start: Instant::now(),
                },
            };
            (api.lynx_windowless_renderer_bind_on_software_present)(renderer, present);
            (api.lynx_windowless_renderer_bind_on_post_task)(renderer, post);
            #[cfg(feature = "standalone")]
            (api.lynx_windowless_renderer_bind_show_text_input)(renderer, keyboard);
            let builder = (api.lynx_view_builder_create)();
            if builder.is_null() {
                return Err("Lynx builder unavailable".into());
            }
            (api.lynx_view_builder_set_screen_size)(builder, &width, &height, &scale);
            (api.lynx_view_builder_set_frame)(builder, &0., &0., &width, &height);
            (api.lynx_view_builder_set_enable_js_runtime)(builder, false);
            (api.lynx_view_builder_set_icu_data_path)(builder, icu.as_ptr());
            (api.lynx_view_builder_set_windowless_renderer)(builder, renderer);
            (api.lynx_view_builder_register_native_module)(
                builder,
                c"UniKit".as_ptr(),
                module,
                null_mut(),
            );
            result.view = (api.lynx_view_create)(builder, null_mut());
            (api.lynx_view_builder_release)(builder);
            if result.view.is_null() {
                return Err("Cannot create Clay view".into());
            }
            result.client = (api.lynx_view_client_create)(null_mut());
            if result.client.is_null() {
                return Err("Cannot create Lynx client".into());
            }
            (api.lynx_view_client_bind_on_received_error)(result.client, error);
            (api.lynx_view_add_client)(result.view, result.client);
            Ok(result)
        }
    }

    pub fn resize(&self, width: f32, height: f32, scale: f32) {
        unsafe {
            (self.api.lynx_view_update_screen_metrics)(self.view, &width, &height, &scale);
            (self.api.lynx_view_set_frame)(self.view, &0., &0., &width, &height);
        }
    }

    pub fn run(&self, task: Task) {
        unsafe {
            #[cfg(any(target_os = "linux", target_os = "android"))]
            if task.runner == 0 {
                (self.api.lynx_windowless_run_ui_task)(task);
                return;
            }
            (self.api.lynx_windowless_renderer_run_task)(self.renderer, task);
        }
    }
}

#[cfg(feature = "standalone")]
impl View {
    pub fn pointer(&mut self, phase: i32, [x, y]: [f64; 2], down: bool, [dx, dy]: [f64; 2]) {
        if phase == 2 {
            self.input.contact = self.input.pointer_events;
        }
        let touch = self.input.contact && (0..=3).contains(&phase);
        if phase == 0 || phase == 1 {
            self.input.contact = false;
        }
        let mut event = Pointer {
            size: size_of::<Pointer>(),
            phase,
            timestamp: self.input.start.elapsed().as_micros() as usize,
            x,
            y,
            kind: if touch { 2 } else { 1 },
            device: i32::from(touch),
            buttons: down.into(),
            signal: (dx != 0. || dy != 0.).into(),
            precise: (dx != 0. || dy != 0.).into(),
            dx,
            dy,
            scale: 1.,
            ..Pointer::default()
        };
        unsafe { (self.api.lynx_windowless_renderer_send_pointer_event)(self.renderer, &mut event) }
    }

    pub fn key(&mut self, key: &str, text: &str) -> Result<()> {
        let logical = match key {
            "Backspace" | "Delete" => {
                return self.update(&serde_json::json!({"type":"shortcut","op":key}));
            }
            "Tab" => 0x100000009,
            "Escape" => 0x10000001b,
            "ArrowDown" => 0x100000301,
            "ArrowLeft" => 0x100000302,
            "ArrowRight" => 0x100000303,
            "ArrowUp" => 0x100000304,
            "End" => 0x100000305,
            "Home" => 0x100000306,
            _ => match text.chars().next() {
                Some(c) if !c.is_control() => c as u64,
                _ => return Ok(()),
            },
        };
        let chars = CString::new(if logical <= 0x10ffff { text } else { "" })?;
        for kind in [2, 1] {
            let mut event = Key {
                size: size_of::<Key>(),
                timestamp: self.input.start.elapsed().as_micros() as f64,
                kind,
                physical: logical,
                logical,
                character: if kind == 2 {
                    chars.as_ptr()
                } else {
                    std::ptr::null()
                },
                synthesized: true,
            };
            unsafe {
                (self.api.lynx_windowless_renderer_send_key_event)(self.renderer, &mut event);
            }
        }
        Ok(())
    }

    pub fn schedule_svg(&mut self) {
        self.input
            .svg_deadline
            .get_or_insert_with(|| Instant::now() + Duration::from_millis(17));
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    pub fn animation_deadline(&self) -> Option<Instant> {
        self.input
            .motion
            .deadline
            .into_iter()
            .chain(self.input.svg_deadline)
            .min()
    }

    fn notify(events: Vec<serde_json::Value>) {
        if !events.is_empty() {
            dispatch(Event::Output(
                serde_json::json!({"type":"animated","events":events}),
            ));
        }
    }

    pub fn animate(&mut self, now: Instant) -> Result<()> {
        if self.input.svg_deadline.is_some_and(|due| due <= now) {
            self.input.svg_deadline = None;
            self.update(&serde_json::json!({"type":"paintSvg"}))?;
        }
        if self.input.motion.deadline.is_some_and(|due| due <= now) {
            let (styles, events) = self.input.motion.tick(now);
            if !styles.is_empty() {
                self.update(&serde_json::json!({"type":"styles","styles":styles}))?;
            }
            Self::notify(events);
        }
        Ok(())
    }

    pub fn update(&mut self, message: &serde_json::Value) -> Result<()> {
        if message["type"] == "animated" {
            let ops = message["ops"]
                .as_array()
                .ok_or("Missing animation commands")?;
            Self::notify(self.input.motion.apply(ops, Instant::now()));
            return Ok(());
        }
        if message["type"] == "commit" {
            fn listens(node: &serde_json::Value) -> bool {
                node["pointer"] == true
                    || node["children"]
                        .as_array()
                        .is_some_and(|items| items.iter().any(listens))
            }
            self.input.pointer_events = message["tree"]
                .as_array()
                .is_some_and(|items| items.iter().any(listens));
        }
        self.submit(message)
    }
}

impl View {
    pub fn submit(&mut self, message: &serde_json::Value) -> Result<()> {
        let json = CString::new(serde_json::to_vec(message)?)?;
        let api = self.api;
        unsafe {
            let data = (api.lynx_template_data_create_from_json)(json.as_ptr());
            if data.is_null() {
                return Err("Invalid Clay template data".into());
            }
            if !self.loaded {
                #[cfg(feature = "standalone")]
                static SOURCE: &str = concat!(include_str!("bridge.lynxml"), "\0");
                #[cfg(not(feature = "standalone"))]
                static SOURCE: &str = concat!(include_str!("fabric.lynxml"), "\0");
                (api.lynx_view_load_lynx_ml)(
                    self.view,
                    SOURCE.as_ptr().cast(),
                    c"file:///unikit.lynxml".as_ptr(),
                    data,
                );
                self.loaded = true;
            } else {
                let meta = (api.lynx_update_meta_create)();
                if meta.is_null() {
                    (api.lynx_template_data_release)(data);
                    return Err("Cannot allocate update".into());
                }
                (api.lynx_update_meta_set_update_data)(meta, data);
                (api.lynx_view_update_data)(self.view, meta);
                (api.lynx_update_meta_release)(meta);
            }
            (api.lynx_template_data_release)(data);
        }
        Ok(())
    }
}

impl Drop for View {
    fn drop(&mut self) {
        unsafe {
            if !self.view.is_null() {
                (self.api.lynx_view_release)(self.view);
            }
            if !self.client.is_null() {
                (self.api.lynx_view_client_release)(self.client);
            }
            (self.api.lynx_windowless_renderer_release)(self.renderer);
        }
    }
}
