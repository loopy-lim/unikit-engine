use crate::scene::{Input, Scene, layout_probe};
#[cfg(feature = "runtime")]
use crate::scene::{ScrollCommand, TextCommand, Update};
use softbuffer::{Context, Surface};
use std::{error::Error, rc::Rc};
use winit::{
    application::ApplicationHandler,
    dpi::PhysicalSize,
    event::{ElementState, MouseButton, WindowEvent},
    event_loop::{ActiveEventLoop, EventLoop},
    platform::wayland::ActiveEventLoopExtWayland,
    window::{Window, WindowId},
};

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Viewport {
    width: u32,
    height: u32,
    screen_width: u32,
    screen_height: u32,
    scale: f64,
}
const _: () = assert!(size_of::<Viewport>() == 24 && std::mem::offset_of!(Viewport, scale) == 16);
impl Viewport {
    fn read(window: &Window, scale: f64) -> Self {
        let size = window.inner_size();
        let screen = window.current_monitor().map_or(size, |m| m.size());
        Self {
            width: size.width,
            height: size.height,
            screen_width: screen.width,
            screen_height: screen.height,
            scale,
        }
    }
}

#[cfg(feature = "runtime")]
static PROXY: std::sync::Mutex<Option<winit::event_loop::EventLoopProxy<Event>>> =
    std::sync::Mutex::new(None);
#[cfg(feature = "runtime")]
fn window_proxy() -> Option<winit::event_loop::EventLoopProxy<Event>> {
    PROXY.lock().ok()?.clone()
}
#[cfg(feature = "runtime")]
#[unsafe(no_mangle)]
extern "C" fn fb_memory_warning() {
    if let Some(proxy) = window_proxy() {
        let _ = proxy.send_event(Event::MemoryWarning);
    }
}
#[cfg(feature = "runtime")]
static PICKER_PARENT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
#[cfg(feature = "runtime")]
#[unsafe(no_mangle)]
extern "C" fn fb_picker_parent() -> u32 {
    PICKER_PARENT.load(std::sync::atomic::Ordering::Acquire)
}
#[cfg(feature = "runtime")]
mod downloads;
#[cfg(feature = "runtime")]
mod parent;
#[cfg(feature = "runtime")]
mod vulkan;
#[cfg(feature = "runtime")]
impl From<accesskit_winit::Event> for Event {
    fn from(value: accesskit_winit::Event) -> Self {
        Self::Access(value)
    }
}

enum Event {
    #[cfg(feature = "runtime")]
    Access(accesskit_winit::Event),
    #[cfg(feature = "runtime")]
    ExportParent(u64, std::sync::mpsc::Sender<Vec<u8>>),
    #[cfg(feature = "runtime")]
    ReleaseParent(u64),
    #[cfg(feature = "runtime")]
    Alert(crate::scene::Alert),
    #[cfg(feature = "runtime")]
    DismissSheet(u64, u64),
    #[cfg(feature = "runtime")]
    ResetSurface,
    #[cfg(feature = "runtime")]
    MemoryWarning,
    #[cfg(feature = "runtime")]
    ImageQuery(u64, std::sync::Arc<str>),
    #[cfg(feature = "runtime")]
    Downloaded(std::sync::Arc<str>, u64, Option<skia_safe::Image>),
    #[cfg(feature = "runtime")]
    LayoutReady,
    #[cfg(feature = "runtime")]
    ScrollTo(ScrollCommand),
    #[cfg(feature = "runtime")]
    SetText(TextCommand),
    #[cfg(feature = "runtime")]
    Refreshing(u64, u64, i32, bool),
    #[cfg(feature = "runtime")]
    Mount(Update),
    #[cfg(feature = "runtime")]
    Redraw(u64),
    #[cfg(feature = "runtime")]
    Stop,
}
#[cfg(feature = "runtime")]
#[derive(Default)]
struct Editing {
    modifiers: winit::keyboard::ModifiersState,
    menu_key: Option<winit::keyboard::PhysicalKey>,
    clipboard: Option<arboard::Clipboard>,
    ime: Option<i32>,
}
struct Display {
    #[cfg(feature = "runtime")]
    access: Option<accesskit_winit::Adapter>,
    #[cfg(feature = "runtime")]
    development: bool,
    #[cfg(feature = "runtime")]
    editing: Editing,
    #[cfg(feature = "runtime")]
    file_drop: crate::scene::DropSession,
    #[cfg(feature = "runtime")]
    thumb: Option<(Input, bool, f32)>,
    #[cfg(feature = "runtime")]
    pan: Option<crate::scene::Pan>,
    #[cfg(feature = "runtime")]
    track: Option<i32>,
    #[cfg(feature = "runtime")]
    hovered: Option<Input>,
    #[cfg(feature = "runtime")]
    hover_path: Vec<Input>,
    #[cfg(feature = "runtime")]
    icon: Option<winit::window::CursorIcon>,
    viewport: Option<Viewport>,
    #[cfg(feature = "runtime")]
    scale: f64,
    #[cfg(feature = "runtime")]
    waiting: bool,
    #[cfg(feature = "runtime")]
    interactive: bool,
    #[cfg(feature = "runtime")]
    mounted: bool,
    #[cfg(feature = "runtime")]
    closing: bool,
    #[cfg(feature = "runtime")]
    js_frame: Option<(u64, std::time::Instant)>,
    #[cfg(feature = "runtime")]
    animation_due: Option<std::time::Instant>,
    #[cfg(feature = "runtime")]
    motion: Option<crate::motion::Motion>,
    #[cfg(feature = "runtime")]
    parent: Option<parent::Exporter>,
    window: Rc<Window>,
    surface: Surface<Rc<Window>, Rc<Window>>,
    raster: skia_safe::Surface,
    #[cfg(feature = "runtime")]
    damage: Option<crate::scene::Damage>,
    #[cfg(feature = "runtime")]
    gpu: Option<vulkan::Vulkan>,
}
fn reload_size(value: &str) -> Option<PhysicalSize<u32>> {
    let (w, h) = value.split_once('x')?;
    let (w, h) = (w.parse::<u32>().ok()?, h.parse::<u32>().ok()?);
    (w > 0 && h > 0 && w <= 16384 && h <= 16384 && u64::from(w) * u64::from(h) <= 67108864)
        .then(|| PhysicalSize::new(w, h))
}
#[test]
fn metro_reload_bounds_physical_size() {
    assert_eq!(reload_size("620x480"), Some(PhysicalSize::new(620, 480)));
    assert_eq!(
        reload_size("16384x4096"),
        Some(PhysicalSize::new(16384, 4096))
    );
    for value in [
        "0x480",
        "1x0",
        "1x1x2",
        "16385x1",
        "1x16385",
        "8192x8193",
        "4294967296x1",
    ] {
        assert_eq!(reload_size(value), None);
    }
}
impl Display {
    fn open(events: &ActiveEventLoop, title: &str, adaptive: bool) -> Result<Self, Box<dyn Error>> {
        let attributes = Window::default_attributes()
            .with_title(title)
            .with_resizable(adaptive);
        let development = adaptive && std::env::var_os("FB_METRO_ENTRY").is_some();
        let attributes = if adaptive {
            let mut size = winit::dpi::Size::from(winit::dpi::LogicalSize::new(800., 600.));
            if development
                && let Some(saved) = std::env::var("FB_RELOAD_SIZE")
                    .ok()
                    .as_deref()
                    .and_then(reload_size)
            {
                size = saved.into();
            }
            attributes.with_inner_size(size).with_visible(false)
        } else {
            attributes.with_inner_size(PhysicalSize::new(800, 600))
        };
        let window = Rc::new(events.create_window(attributes)?);
        #[cfg(feature = "runtime")]
        let motion = if crate::motion::enabled() {
            Some(crate::motion::Motion::open(&window)?)
        } else {
            None
        };
        let context = Context::new(window.clone())?;
        let surface = Surface::new(&context, window.clone())?;
        let raster =
            skia_safe::surfaces::raster_n32_premul((800, 600)).ok_or("No raster surface")?;
        window.request_redraw();
        Ok(Self {
            #[cfg(feature = "runtime")]
            access: None,
            #[cfg(feature = "runtime")]
            development,
            #[cfg(feature = "runtime")]
            editing: Editing::default(),
            #[cfg(feature = "runtime")]
            file_drop: Default::default(),
            #[cfg(feature = "runtime")]
            thumb: None,
            #[cfg(feature = "runtime")]
            pan: None,
            #[cfg(feature = "runtime")]
            track: None,
            #[cfg(feature = "runtime")]
            hovered: None,
            #[cfg(feature = "runtime")]
            hover_path: Vec::new(),
            #[cfg(feature = "runtime")]
            icon: Some(winit::window::CursorIcon::Default),
            viewport: adaptive.then(|| Viewport::read(&window, window.scale_factor())),
            #[cfg(feature = "runtime")]
            scale: window.scale_factor(),
            #[cfg(feature = "runtime")]
            waiting: false,
            #[cfg(feature = "runtime")]
            interactive: !adaptive,
            #[cfg(feature = "runtime")]
            mounted: !adaptive,
            #[cfg(feature = "runtime")]
            closing: false,
            #[cfg(feature = "runtime")]
            js_frame: None,
            #[cfg(feature = "runtime")]
            animation_due: None,
            #[cfg(feature = "runtime")]
            motion,
            #[cfg(feature = "runtime")]
            parent: None,
            window,
            surface,
            raster,
            #[cfg(feature = "runtime")]
            damage: (adaptive && std::env::var("UNIKIT_DESKTOP_DAMAGE").as_deref() != Ok("full"))
                .then(Default::default),
            #[cfg(feature = "runtime")]
            gpu: if std::env::var("UNIKIT_DESKTOP_RENDERER").as_deref() == Ok("vulkan") {
                vulkan::Vulkan::new()
                    .map_err(|e| {
                        crate::diagnostics::line(format_args!("Vulkan unavailable: {e}; using CPU"))
                    })
                    .ok()
            } else {
                None
            },
        })
    }
    #[cfg(feature = "runtime")]
    fn frame_interval(&self) -> std::time::Duration {
        let rate = self
            .window
            .current_monitor()
            .and_then(|m| m.refresh_rate_millihertz())
            .filter(|&rate| rate > 0)
            .unwrap_or(60_000);
        std::time::Duration::from_nanos(1_000_000_000_000 / u64::from(rate))
    }
    #[cfg(feature = "runtime")]
    fn reconcile_pan(&mut self, scene: &mut Scene) {
        if let Some(pan) = self.pan.take_if(|pan| !scene.reconcile_pan(pan)) {
            scene.interrupt_pan(pan);
        }
    }
    #[cfg(feature = "runtime")]
    fn reveal_editor(&self, scene: &mut Scene) {
        if self.pan.is_none()
            && self.thumb.is_none()
            && let Some(tag) = scene.active()
        {
            scene.reveal_target(tag);
        }
    }
    #[cfg(feature = "runtime")]
    fn window_menu(
        &mut self,
        event: &winit::event::KeyEvent,
        scene: &Scene,
        captured: bool,
    ) -> bool {
        use winit::keyboard::{ModifiersState, NamedKey};
        use winit::platform::wayland::WindowExtWayland;
        if self.editing.menu_key == Some(event.physical_key) {
            if event.repeat {
                return true;
            }
            self.editing.menu_key = None;
        }
        if event.state != ElementState::Pressed
            || event.logical_key != NamedKey::Space
            || self.editing.modifiers != ModifiersState::ALT
        {
            return false;
        }
        if event.repeat {
            return true;
        }
        self.editing.menu_key = Some(event.physical_key);
        if !captured
            && self.pan.is_none()
            && self.thumb.is_none()
            && !scene.composing()
            && !scene.has_alert()
            && !scene.has_menu()
            && scene.top_modal().is_none()
        {
            self.window.request_key_menu(event);
        }
        true
    }
    #[cfg(feature = "runtime")]
    fn set_ime_target(&mut self, tag: Option<i32>) {
        if tag == self.editing.ime {
            return;
        }
        if self.editing.ime.is_some() {
            self.window.set_ime_allowed(false);
        }
        if tag.is_some() {
            self.window.set_ime_allowed(true);
        }
        self.editing.ime = tag;
    }
    #[cfg(feature = "runtime")]
    fn hover(
        &mut self,
        scene: &Scene,
        position: Option<winit::dpi::PhysicalPosition<f64>>,
        pressed: bool,
    ) -> Option<Input> {
        use winit::window::CursorIcon;
        let next = position.and_then(|p| {
            let p = p.to_logical::<f32>(self.viewport.map_or(1., |v| v.scale));
            scene.mouse_input(p.x, p.y, self.editing.modifiers, pressed)
        });
        let icon = if self.pan.is_some() || self.thumb.is_some() {
            Some(CursorIcon::Grabbing)
        } else {
            next.map_or(Some(CursorIcon::Default), |input| scene.cursor_icon(input))
        };
        if icon != self.icon {
            if let Some(icon) = icon {
                self.window.set_cursor(icon);
            }
            if self.icon.is_some() != icon.is_some() {
                self.window.set_cursor_visible(icon.is_some());
            }
            self.icon = icon;
        }
        if self.hovered == next {
            return None;
        }
        let previous = std::mem::replace(&mut self.hovered, next);
        let mut input = if let Some(input) = next {
            scene.hover_path(input, &mut self.hover_path);
            input
        } else {
            let target = previous
                .into_iter()
                .chain(self.hover_path.drain(..))
                .find(|&item| scene.current(item));
            target?
        };
        input.phase = if next.is_some() { 7 } else { 8 };
        Some(input)
    }
    fn present(&mut self, scene: &mut Scene) -> Result<(), Box<dyn Error>> {
        let size = self.viewport.map_or_else(
            || self.window.inner_size(),
            |v| PhysicalSize::new(v.width, v.height),
        );
        if size.width == 0 || size.height == 0 {
            return Ok(());
        }
        #[cfg(feature = "runtime")]
        let marker = if let Some(m) = &self.motion {
            let Some(x) = m.advance(scene)? else {
                return Ok(());
            };
            Some(x)
        } else {
            None
        };
        #[cfg(not(feature = "runtime"))]
        let marker: Option<u32> = None;
        if self.viewport.is_none() && marker.is_none() && size != PhysicalSize::new(800, 600) {
            return Err("Probe requires 800x600 physical pixels".into());
        }
        self.surface
            .resize(size.width.try_into()?, size.height.try_into()?)?;
        if self.raster.width() != size.width as i32 || self.raster.height() != size.height as i32 {
            self.raster =
                skia_safe::surfaces::raster_n32_premul((size.width as i32, size.height as i32))
                    .ok_or("Resize failed")?;
        }
        #[cfg(feature = "runtime")]
        scene.report_scroll()?;
        let full = skia_safe::IRect::from_wh(size.width as i32, size.height as i32);
        let scale = self
            .viewport
            .map_or((size.width as f32 / 800., size.height as f32 / 600.), |v| {
                (v.scale as f32, v.scale as f32)
            });
        #[cfg(feature = "runtime")]
        let mut region = self
            .damage
            .as_mut()
            .filter(|_| marker.is_none())
            .map_or(full, |damage| {
                damage.frame(scene, full, scale.0, self.gpu.is_some())
            });
        #[cfg(not(feature = "runtime"))]
        let region = full;
        let paint = |canvas: &skia_safe::Canvas, rect: skia_safe::IRect| {
            canvas.save();
            canvas.clip_irect(rect, None);
            canvas.scale(scale);
            scene.draw(canvas);
            canvas.restore();
        };
        #[cfg(feature = "runtime")]
        if let Some(gpu) = &mut self.gpu
            && let Err(e) = gpu.render(&mut self.raster, region, |canvas| paint(canvas, region))
        {
            crate::diagnostics::line(format_args!("Vulkan failed: {e}; using CPU"));
            self.gpu = None;
            region = full;
        }
        #[cfg(feature = "runtime")]
        let cpu = self.gpu.is_none();
        #[cfg(not(feature = "runtime"))]
        let cpu = true;
        if cpu {
            paint(self.raster.canvas(), region);
        }
        #[cfg(feature = "runtime")]
        {
            if let Some((x, y, h)) = self.editing.ime.and_then(|tag| scene.ime_area(tag)) {
                let scale = self.viewport.map_or(1., |v| v.scale);
                self.window.set_ime_cursor_area(
                    winit::dpi::PhysicalPosition::new(x as f64 * scale, y as f64 * scale),
                    PhysicalSize::new(1u32, (h as f64 * scale).ceil() as u32),
                );
            }
        }
        let pixels = self.raster.peek_pixels().ok_or("Missing Skia pixels")?;
        let bytes = pixels.bytes().ok_or("Missing buffer")?;
        let mut out = self.surface.buffer_mut()?;
        let copy = if out.age() == 1
            && i16::try_from(region.left).is_ok()
            && i16::try_from(region.top).is_ok()
            && u16::try_from(region.width()).is_ok()
            && u16::try_from(region.height()).is_ok()
        {
            region
        } else {
            full
        };
        let x = copy.left as usize..copy.right as usize;
        for (src, dst) in bytes
            .chunks_exact(pixels.row_bytes())
            .zip(out.chunks_exact_mut(size.width as usize))
            .take(copy.bottom as usize)
            .skip(copy.top as usize)
        {
            for (p, c) in src[x.start * 4..x.end * 4]
                .chunks_exact(4)
                .zip(&mut dst[x.clone()])
            {
                *c = u32::from_ne_bytes(p.try_into()?) & 0xffffff;
            }
        }
        #[cfg(feature = "runtime")]
        if let (Some(m), Some(x)) = (&self.motion, marker) {
            m.prepare(&self.window, x, &out)?;
        }
        out.present_with_damage(&[softbuffer::Rect {
            x: copy.left as u32,
            y: copy.top as u32,
            width: (copy.width() as u32).try_into()?,
            height: (copy.height() as u32).try_into()?,
        }])?;
        if crate::scene::fixture_trace() {
            crate::diagnostics::line(format_args!(
                "paint={} region={},{},{},{} copy={}x{}",
                if cpu { "cpu" } else { "vulkan" },
                region.left,
                region.top,
                region.width(),
                region.height(),
                copy.width(),
                copy.height()
            ));
        }
        #[cfg(feature = "runtime")]
        scene.alert_presented();
        #[cfg(feature = "runtime")]
        if let Some(adapter) = &mut self.access {
            adapter.update_if_active(|| scene.access_tree(self.scale as f32));
        }
        #[cfg(feature = "runtime")]
        if let Some(m) = &mut self.motion {
            return m.submitted(&self.window);
        }
        if crate::scene::fixture_trace() {
            crate::diagnostics::line(format_args!(
                "presented {}x{} {}",
                size.width,
                size.height,
                scene.label()
            ));
        } else {
            crate::diagnostics::line(format_args!("presented {}x{}", size.width, size.height));
        }
        Ok(())
    }
}
struct Desktop {
    #[cfg(feature = "runtime")]
    proxy: Option<winit::event_loop::EventLoopProxy<Event>>,
    #[cfg(feature = "runtime")]
    downloads: downloads::Downloads,
    #[cfg(feature = "runtime")]
    startup: Option<std::sync::mpsc::SyncSender<Viewport>>,
    display: Option<Display>,
    scene: Scene,
    cursor: Option<winit::dpi::PhysicalPosition<f64>>,
    capture: Option<Input>,
    live: bool,
    shown: bool,
    error: Option<Box<dyn Error>>,
}
impl Desktop {
    fn dispatch(&mut self, events: &ActiveEventLoop, input: Input) {
        if !self.live {
            return;
        }
        #[cfg(feature = "runtime")]
        if unsafe { fb_dispatch_input(&input) } != 0 {
            self.error = Some("Input queue closed".into());
            events.exit();
        }
        #[cfg(not(feature = "runtime"))]
        let _ = (events, input);
    }
    fn cancel_capture(&mut self, events: &ActiveEventLoop) {
        let Some(mut input) = self.capture.take() else {
            return;
        };
        #[cfg(feature = "runtime")]
        if let Some(display) = &self.display {
            let mut pointer = self.scene.pointer(input, display.editing.modifiers, false);
            pointer.phase = 11;
            self.dispatch(events, pointer);
        }
        input.phase = 3;
        self.dispatch(events, input);
    }
}
impl ApplicationHandler<Event> for Desktop {
    fn memory_warning(&mut self, _: &ActiveEventLoop) {
        self.scene.trim_images();
        #[cfg(feature = "runtime")]
        crate::scene::reset_paragraph_cache();
        if crate::scene::fixture_trace() {
            crate::diagnostics::line(format_args!("Memory warning: caches trimmed"));
        }
    }
    #[cfg(feature = "runtime")]
    fn about_to_wait(&mut self, events: &ActiveEventLoop) {
        let Some(display) = &mut self.display else {
            return;
        };
        events.set_control_flow(winit::event_loop::ControlFlow::Wait);
        if display.closing {
            return;
        }
        if let Some((epoch, due)) = display.js_frame {
            if std::time::Instant::now() >= due {
                display.js_frame = None;
                if unsafe { fb_js_redraw(epoch) } != 0 {
                    self.error = Some("JS frame queue closed".into());
                    events.exit();
                    return;
                }
            } else {
                events.set_control_flow(winit::event_loop::ControlFlow::WaitUntil(due));
            }
        }
        if let Some(due) = display.animation_due {
            if due <= std::time::Instant::now() {
                display.animation_due = None;
                display.window.request_redraw();
            } else if display.js_frame.is_none_or(|(_, t)| due < t) {
                events.set_control_flow(winit::event_loop::ControlFlow::WaitUntil(due));
            }
        }
        let (expired, deadline) = self.scene.indicator_timer(
            std::time::Instant::now(),
            display
                .thumb
                .map(|(input, _, _)| input.tag)
                .or_else(|| display.pan.as_ref().map(|pan| pan.active()))
                .or(display.track),
        );
        if expired {
            display.window.request_redraw();
        }
        if let Some(due) = deadline
            && display.js_frame.is_none_or(|(_, t)| due < t)
            && display.animation_due.is_none_or(|t| due < t)
        {
            events.set_control_flow(winit::event_loop::ControlFlow::WaitUntil(due));
        }
        if let Some(motion) = &mut display.motion {
            motion.schedule(&display.window, events);
        }
        if let Some(parent) = &mut display.parent {
            parent.poll(events);
        }
        match display.file_drop.update(
            &self.scene,
            &display.window,
            display.scale,
            display.interactive,
        ) {
            Ok(true) => {
                use winit::event_loop::ControlFlow;
                let deadline = std::time::Instant::now() + std::time::Duration::from_millis(32);
                match events.control_flow() {
                    ControlFlow::Poll => (),
                    ControlFlow::WaitUntil(t) if t < deadline => (),
                    _ => events.set_control_flow(ControlFlow::WaitUntil(deadline)),
                }
            }
            Ok(false) => (),
            Err(error) => {
                self.error = Some(error.into());
                events.exit();
            }
        }
    }
    #[cfg(feature = "runtime")]
    fn user_event(&mut self, events: &ActiveEventLoop, event: Event) {
        let update_downloads = matches!(
            event,
            Event::Mount(_) | Event::ImageQuery(..) | Event::Downloaded(..)
        );
        match event {
            Event::ExportParent(id, reply) => {
                if let Some(d) = &mut self.display
                    && !d.closing
                {
                    if d.parent.is_none() {
                        d.parent = parent::Exporter::new(&d.window);
                    }
                    if let Some(parent) = &mut d.parent {
                        parent.request(id, reply);
                    }
                }
            }
            Event::ReleaseParent(id) => {
                if let Some(parent) = self.display.as_mut().and_then(|d| d.parent.as_mut()) {
                    parent.release(id);
                }
            }
            Event::MemoryWarning => self.memory_warning(events),
            Event::ResetSurface => {
                self.downloads.reset();
                crate::scene::reset_paragraph_cache();
            }
            Event::Alert(alert) => {
                if self.display.as_ref().is_none_or(|d| d.closing) {
                    return;
                }
                match self.scene.show_alert(alert) {
                    Ok(false) => return,
                    Err(error) => {
                        self.error = Some(error.into());
                        events.exit();
                        return;
                    }
                    Ok(true) => (),
                }
                self.cancel_capture(events);
                if let Some(d) = &mut self.display {
                    if let Some(pan) = d.pan.take() {
                        self.scene.cancel_pan(pan);
                    }
                    d.track = None;
                    d.thumb = None;
                    d.set_ime_target(None);
                    d.window.request_redraw();
                }
            }
            Event::DismissSheet(epoch, request) => {
                if let Some(d) = &mut self.display
                    && !d.closing
                {
                    match self.scene.dismiss_sheet(epoch, request) {
                        Ok(true) => {
                            d.set_ime_target(self.scene.ime_target());
                            d.window.request_redraw();
                        }
                        Ok(false) => (),
                        Err(e) => {
                            self.error = Some(e.into());
                            events.exit();
                        }
                    }
                }
            }
            Event::ImageQuery(token, uri) => match self.scene.query_cached(&uri, token) {
                Ok(false) => self.downloads.query(token, uri),
                Ok(true) => (),
                Err(e) => {
                    self.error = Some(e.into());
                    events.exit();
                }
            },
            Event::Downloaded(uri, id, pixels) => {
                if let Err(e) = self.downloads.finish(&mut self.scene, &uri, id, pixels) {
                    self.error = Some(e.into());
                    events.exit();
                } else if let Some(d) = &self.display {
                    d.window.request_redraw();
                }
            }
            Event::Access(event) => {
                let Some(d) = &mut self.display else { return };
                if d.closing || d.window.id() != event.window_id {
                    return;
                }
                match event.window_event {
                    accesskit_winit::WindowEvent::ActionRequested(action) if d.interactive => {
                        match self.scene.access_action(action) {
                            Ok(true) => {
                                d.set_ime_target(self.scene.ime_target());
                                d.window.request_redraw();
                            }
                            Ok(false) => (),
                            Err(error) => {
                                self.error = Some(error.into());
                                events.exit();
                            }
                        }
                    }
                    accesskit_winit::WindowEvent::InitialTreeRequested => d.window.request_redraw(),
                    _ => (),
                }
            }
            Event::Refreshing(epoch, generation, tag, refreshing) => {
                if let Some(d) = &mut self.display
                    && !d.closing
                    && self
                        .scene
                        .set_refreshing(epoch, generation, tag, refreshing)
                {
                    d.reconcile_pan(&mut self.scene);
                    d.window.request_redraw();
                }
            }
            Event::SetText(cmd) => {
                let composing = self.scene.composing();
                if let Some(d) = &mut self.display
                    && !d.closing
                    && self.scene.set_text(cmd)
                {
                    if composing && !self.scene.composing() {
                        d.set_ime_target(None);
                        d.set_ime_target(self.scene.ime_target());
                    }
                    if let Some(damage) = &mut d.damage {
                        *damage = Default::default();
                    }
                    d.window.request_redraw();
                }
            }
            Event::ScrollTo(cmd) => {
                if let Some(d) = &mut self.display
                    && !d.closing
                {
                    if d.pan.as_ref().is_some_and(|pan| pan.replaced_by(cmd))
                        && let Some(pan) = d.pan.take()
                    {
                        self.scene.interrupt_pan(pan);
                        d.window.request_redraw();
                    }
                    d.thumb = d.thumb.filter(|(input, _, _)| !cmd.replaces(*input));
                    if self.scene.scroll_to(cmd) {
                        d.window.request_redraw();
                    }
                }
            }
            Event::LayoutReady => {
                if let Some(d) = &mut self.display {
                    d.waiting = false;
                    d.window.request_redraw();
                }
            }
            Event::Mount(update) => {
                let composing = self.scene.composing();
                if !update.mount(&mut self.scene) {
                    self.error = Some("Invalid Fabric transaction".into());
                    events.exit();
                    return;
                }
                if let Some(mut detached) =
                    self.capture.take_if(|input| !self.scene.current(*input))
                {
                    detached.phase = 12;
                    self.dispatch(events, detached);
                } else if self
                    .capture
                    .is_some_and(|input| !self.scene.in_active_overlay(input.tag))
                {
                    self.cancel_capture(events);
                }
                if let Some(d) = &mut self.display {
                    d.reconcile_pan(&mut self.scene);
                    d.thumb = d
                        .thumb
                        .filter(|&(input, axis, _)| self.scene.thumb_valid(input, axis));
                    if composing && !self.scene.composing() {
                        d.set_ime_target(None);
                    }
                    d.set_ime_target(self.scene.ime_target());
                    if !d.mounted {
                        d.mounted = true;
                        d.window.set_visible(true);
                    }
                    d.window.request_redraw();
                }
            }
            Event::Redraw(epoch) => {
                if let Some(display) = &mut self.display
                    && !display.closing
                {
                    let mut due = std::time::Instant::now();
                    if display.motion.is_none() {
                        due += display.frame_interval();
                    }
                    display.js_frame = Some((epoch, due));
                }
            }
            Event::Stop => events.exit(),
        }
        if update_downloads
            && let Some(proxy) = &self.proxy
            && let Err(e) = self.downloads.reconcile(&mut self.scene, proxy)
        {
            self.error = Some(e.into());
            events.exit();
        }
    }
    fn resumed(&mut self, events: &ActiveEventLoop) {
        if self.display.is_some() {
            return;
        }
        #[cfg(feature = "runtime")]
        let adaptive = self.startup.is_some();
        #[cfg(not(feature = "runtime"))]
        let adaptive = false;
        match Display::open(
            events,
            if self.live {
                "UniKit Desktop"
            } else {
                "Fabric • Native layout probe"
            },
            adaptive,
        ) {
            Ok(d) => {
                #[cfg(feature = "runtime")]
                let mut d = d;
                #[cfg(feature = "runtime")]
                if adaptive
                    && std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_some()
                    && std::env::var_os("NO_AT_BRIDGE").is_none_or(|flag| flag != "1")
                    && let Some(proxy) = self.proxy.clone()
                {
                    d.access = Some(accesskit_winit::Adapter::with_event_loop_proxy(
                        events, &d.window, proxy,
                    ));
                }
                #[cfg(feature = "runtime")]
                if let Some(xid) = crate::scene::DropSession::xid(&d.window) {
                    PICKER_PARENT.store(xid, std::sync::atomic::Ordering::Release);
                }
                #[cfg(feature = "runtime")]
                if adaptive {
                    *PROXY.lock().unwrap_or_else(|e| e.into_inner()) = self.proxy.clone();
                }
                #[cfg(feature = "runtime")]
                if let Some(tx) = self.startup.take()
                    && tx.send(d.viewport.unwrap()).is_err()
                {
                    events.exit();
                    return;
                }
                self.display = Some(d);
            }
            Err(e) => {
                self.error = Some(e);
                events.exit()
            }
        }
    }
    fn window_event(&mut self, events: &ActiveEventLoop, id: WindowId, ev: WindowEvent) {
        let Some(display) = &mut self.display else {
            return;
        };
        if display.window.id() != id {
            return;
        }
        #[cfg(feature = "runtime")]
        if let Some(adapter) = &mut display.access {
            adapter.process_event(&display.window, &ev);
        }
        #[cfg(feature = "runtime")]
        if display.closing {
            return;
        }
        #[cfg(feature = "runtime")]
        if let WindowEvent::ScaleFactorChanged { scale_factor, .. } = &ev {
            display.scale = *scale_factor;
        }
        #[cfg(feature = "runtime")]
        if !display.mounted
            || (!display.interactive
                && matches!(
                    ev,
                    WindowEvent::MouseInput { .. } | WindowEvent::MouseWheel { .. }
                ))
        {
            return;
        }
        #[cfg(feature = "runtime")]
        if !self.scene.has_alert()
            && let Err(error) = display.file_drop.event(&self.scene, &ev)
        {
            self.error = Some(error.into());
            events.exit();
            return;
        }
        #[cfg(feature = "runtime")]
        let update_hover = matches!(
            &ev,
            WindowEvent::CursorMoved { .. }
                | WindowEvent::CursorLeft { .. }
                | WindowEvent::Focused(false)
                | WindowEvent::RedrawRequested
                | WindowEvent::MouseInput { .. }
        );
        let cursor = self.cursor.map(|point| {
            let p = point.to_logical::<f32>(display.viewport.map_or(1., |v| v.scale));
            (p.x, p.y)
        });
        #[cfg(feature = "runtime")]
        if self.live {
            if let WindowEvent::KeyboardInput {
                event,
                is_synthetic: false,
                ..
            } = &ev
                && display.window_menu(event, &self.scene, self.capture.is_some())
            {
                return;
            }
            if self.scene.has_alert() {
                match self.scene.alert_event(
                    &ev,
                    cursor,
                    display.editing.modifiers,
                    display.viewport.map_or(1., |v| v.scale),
                ) {
                    Ok(true) => {
                        display.set_ime_target(self.scene.ime_target());
                        display.window.request_redraw();
                        return;
                    }
                    Ok(false) => (),
                    Err(error) => {
                        self.error = Some(error.into());
                        events.exit();
                        return;
                    }
                }
            }
            let menu = self.scene.has_menu();
            let result = match &ev {
                WindowEvent::KeyboardInput {
                    event,
                    is_synthetic: false,
                    ..
                } if event.state == ElementState::Pressed
                    && display.pan.is_none()
                    && display.thumb.is_none() =>
                {
                    self.scene.overlay_key(
                        &event.logical_key,
                        display.editing.modifiers,
                        event.repeat,
                    )
                }
                WindowEvent::MouseInput {
                    state: ElementState::Pressed,
                    button: MouseButton::Right,
                    ..
                } if self.capture.is_none() && display.pan.is_none() && display.thumb.is_none() => {
                    cursor.map_or(Ok(false), |(x, y)| self.scene.overlay_context_menu(x, y))
                }
                WindowEvent::MouseInput {
                    state: ElementState::Pressed,
                    button: MouseButton::Left,
                    ..
                } if menu => {
                    cursor.map_or_else(|| Ok(true), |(x, y)| self.scene.overlay_pointer_press(x, y))
                }
                WindowEvent::CursorMoved { position, .. } if menu => {
                    self.cursor = Some(*position);
                    let p = position.to_logical::<f32>(display.scale);
                    if self.scene.overlay_pointer_move(p.x, p.y) {
                        display.window.request_redraw();
                    }
                    return;
                }
                WindowEvent::MouseWheel { delta, .. } if menu => {
                    let y = match delta {
                        winit::event::MouseScrollDelta::LineDelta(_, y) => f64::from(*y),
                        winit::event::MouseScrollDelta::PixelDelta(p) => p.y,
                    };
                    self.scene.scroll_menu(y);
                    display.window.request_redraw();
                    return;
                }
                WindowEvent::MouseInput { .. } | WindowEvent::Ime(_) if menu => {
                    return;
                }
                WindowEvent::Focused(false)
                | WindowEvent::Resized(_)
                | WindowEvent::ScaleFactorChanged { .. }
                | WindowEvent::CloseRequested
                    if menu =>
                {
                    self.scene.dismiss_menu().map(|_| {
                        display.window.request_redraw();
                        false
                    })
                }
                _ => Ok(false),
            };
            if menu != self.scene.has_menu() {
                display.set_ime_target(self.scene.ime_target());
            }
            match result {
                Ok(false) => (),
                Ok(true) => {
                    display.window.request_redraw();
                    return;
                }
                Err(error) => {
                    self.error = Some(error.into());
                    events.exit();
                    return;
                }
            }
        }
        #[cfg(feature = "runtime")]
        let cancel_key = matches!(&ev,WindowEvent::KeyboardInput{event,is_synthetic:false,..} if event.state==ElementState::Pressed && !event.repeat && matches!(event.logical_key,winit::keyboard::Key::Named(winit::keyboard::NamedKey::Tab|winit::keyboard::NamedKey::Escape)));
        #[cfg(feature = "runtime")]
        if display.pan.is_some() {
            match &ev {
                WindowEvent::MouseWheel { .. }
                | WindowEvent::MouseInput {
                    button: MouseButton::Left,
                    ..
                } => return,
                WindowEvent::CloseRequested => display.pan = None,
                _ if cancel_key || matches!(ev, WindowEvent::Focused(false)) => {
                    if let Some(pan) = display.pan.take() {
                        self.scene.cancel_pan(pan);
                        display.window.request_redraw();
                    }
                }
                _ => {}
            }
        }
        #[cfg(feature = "runtime")]
        if display.thumb.is_some() {
            match &ev {
                WindowEvent::MouseWheel { .. } => return,
                WindowEvent::MouseInput {
                    button: MouseButton::Left,
                    state,
                    ..
                } => {
                    if *state == ElementState::Released {
                        display.thumb = None;
                        display.track = cursor.and_then(|(x, y)| self.scene.hover_track(x, y));
                        display.window.request_redraw();
                    }
                    return;
                }
                WindowEvent::Focused(false)
                | WindowEvent::Resized(_)
                | WindowEvent::ScaleFactorChanged { .. }
                | WindowEvent::CloseRequested => display.thumb = None,
                _ if cancel_key => display.thumb = None,
                _ => {}
            }
        }
        #[cfg(feature = "runtime")]
        if let WindowEvent::Focused(active) = ev
            && self.live
            && unsafe { fb_window_focus(active.into()) } != 0
        {
            self.error = Some("Focus queue closed".into());
            events.exit();
            return;
        }
        match ev {
            #[cfg(feature = "runtime")]
            WindowEvent::CloseRequested if self.live => match unsafe { fb_request_stop(0) } {
                0 => {
                    display.closing = true;
                    display.js_frame = None;
                    self.capture = None;
                }
                _ => {
                    self.error = Some("Stop failed".into());
                    events.exit()
                }
            },
            WindowEvent::CloseRequested => events.exit(),
            WindowEvent::Occluded(true) => self.scene.trim_images(),
            #[cfg(feature = "runtime")]
            WindowEvent::KeyboardInput { event, .. }
                if self.live
                    && !crate::motion::enabled()
                    && std::env::var("FB_NATIVE_ANIMATED").as_deref() != Ok("1")
                    && !event.repeat
                    && event.state == ElementState::Pressed
                    && event.logical_key == winit::keyboard::NamedKey::F5 =>
            {
                self.capture = None;
                if unsafe { fb_restart_surface() } != 0 {
                    self.error = Some("Restart failed".into());
                    events.exit()
                }
            }
            #[cfg(feature = "runtime")]
            WindowEvent::KeyboardInput {
                event,
                is_synthetic,
                ..
            } if self.live && event.state == ElementState::Pressed => {
                if is_synthetic || self.scene.has_alert() {
                    return;
                }
                let mods = display.editing.modifiers;
                if !event.repeat && display.development {
                    use winit::keyboard::NamedKey::*;
                    let shortcut = if mods == winit::keyboard::ModifiersState::CONTROL
                        && !self.scene.composing()
                    {
                        match event.logical_key.as_ref() {
                            winit::keyboard::Key::Character("r") => Some(0),
                            winit::keyboard::Key::Character("m") => Some(13),
                            _ => None,
                        }
                    } else if mods.is_empty() {
                        [F1, F2, F3, F4, F5, F6, F7, F8, F9, F10, F11, F12]
                            .iter()
                            .position(|key| event.logical_key == *key)
                            .map(|i| i as u32 + 1)
                    } else {
                        None
                    };
                    if let Some(function_key) = shortcut {
                        if unsafe { fb_dev_shortcut(function_key) } != 0 {
                            self.error = Some("Dev shortcut dispatch failed".into());
                            events.exit();
                        }
                        return;
                    }
                }
                if let Some(redraw) = self.scene.selection_key(
                    &event.logical_key,
                    mods,
                    &mut display.editing.clipboard,
                ) {
                    if redraw {
                        display.window.request_redraw();
                    }
                    return;
                }
                let dragging = display.pan.is_some() || display.thumb.is_some();
                let handled = self
                    .scene
                    .navigate(&event.logical_key, mods, event.repeat, dragging)
                    .and_then(|handled| {
                        if handled {
                            return Ok(true);
                        }
                        let edited =
                            self.scene
                                .edit(&event, mods, &mut display.editing.clipboard)?;
                        if edited {
                            display.reveal_editor(&mut self.scene);
                        }
                        Ok(edited)
                    });
                match handled {
                    Ok(true) => {
                        display.set_ime_target(self.scene.ime_target());
                        display.window.request_redraw();
                    }
                    Ok(false) => {}
                    Err(reason) => {
                        self.error = Some(reason.into());
                        events.exit();
                    }
                }
            }
            #[cfg(feature = "runtime")]
            WindowEvent::ModifiersChanged(mods) => display.editing.modifiers = mods.state(),
            #[cfg(feature = "runtime")]
            WindowEvent::Ime(ime) if self.live => {
                use winit::event::Ime;
                let input =
                    matches!(&ime, Ime::Preedit(text, _) | Ime::Commit(text) if !text.is_empty());
                match self.scene.ime(ime) {
                    Ok(true) => {
                        if input {
                            display.reveal_editor(&mut self.scene);
                        }
                        display.window.request_redraw();
                    }
                    Ok(false) => {}
                    Err(reason) => {
                        self.error = Some(reason.into());
                        events.exit();
                    }
                }
            }
            #[cfg(feature = "runtime")]
            WindowEvent::Resized(_)
            | WindowEvent::ScaleFactorChanged { .. }
            | WindowEvent::Moved(_)
                if display.viewport.is_some() =>
            {
                display.window.request_redraw();
                if !matches!(ev, WindowEvent::Moved(_)) {
                    display.interactive = false;
                    display.thumb = None;
                    if let Some(pan) = display.pan.take() {
                        self.scene.cancel_pan(pan);
                    }
                    display.track = None;
                    self.cancel_capture(events);
                }
            }
            WindowEvent::RedrawRequested => {
                #[cfg(feature = "runtime")]
                if let Some(previous) = display.viewport {
                    let next = Viewport::read(&display.window, display.scale);
                    if display.waiting || next.width == 0 || next.height == 0 {
                        return;
                    }
                    if next != previous {
                        display.viewport = Some(next);
                        display.waiting = true;
                        if next.width != previous.width
                            || next.height != previous.height
                            || next.scale != previous.scale
                        {
                            display.interactive = false;
                            display.thumb = None;
                            if let Some(pan) = display.pan.take() {
                                self.scene.cancel_pan(pan);
                            }
                            display.track = None;
                            self.cancel_capture(events);
                        }
                        if unsafe { fb_window_resize(next) } != 0 {
                            self.error = Some("Viewport update rejected".into());
                            events.exit();
                        }
                        return;
                    }
                }
                let now = std::time::Instant::now();
                #[cfg(feature = "runtime")]
                {
                    if display.animation_due.is_none_or(|due| due <= now) {
                        self.scene.advance_wheel(now);
                        display.reconcile_pan(&mut self.scene);
                        display.animation_due = None;
                    }
                    let start = if self.scene.has_spinner() {
                        Some(now)
                    } else {
                        self.scene.wheel_start()
                    };
                    display.animation_due = start.map(|start| {
                        let frame = now + display.frame_interval();
                        start.max(display.animation_due.unwrap_or(frame).min(frame))
                    });
                }
                #[cfg(not(feature = "runtime"))]
                if self.scene.advance_wheel(now) {
                    display.window.request_redraw();
                }
                if let Err(e) = display.present(&mut self.scene) {
                    self.error = Some(e);
                    events.exit()
                } else {
                    #[cfg(feature = "runtime")]
                    {
                        display.interactive = true;
                    }
                    self.shown = true;
                }
            }
            #[cfg(feature = "runtime")]
            WindowEvent::MouseInput {
                button: MouseButton::Middle,
                state,
                ..
            } => match state {
                ElementState::Pressed
                    if display.thumb.is_none()
                        && self.capture.is_none()
                        && display.pan.is_none() =>
                {
                    display.pan = cursor
                        .and_then(|(x, y)| self.scene.begin_pan(x, y, std::time::Instant::now()));
                    if display.pan.is_some() {
                        display.track = None;
                    }
                }
                ElementState::Released => {
                    if let Some(pan) = display.pan.take() {
                        if let Err(reason) = self.scene.release_pan(pan, std::time::Instant::now())
                        {
                            self.error = Some(reason.into());
                            events.exit();
                            return;
                        }
                        display.window.request_redraw();
                    }
                }
                _ => {}
            },
            WindowEvent::MouseWheel { delta, .. } => {
                let (delta, smooth) = match delta {
                    winit::event::MouseScrollDelta::LineDelta(x, y) => ((x * 48., y * 48.), true),
                    winit::event::MouseScrollDelta::PixelDelta(point) => {
                        let p = point.to_logical::<f32>(display.viewport.map_or(1., |v| v.scale));
                        ((p.x, p.y), false)
                    }
                };
                #[cfg(feature = "runtime")]
                let delta = if display.editing.modifiers.shift_key() && delta.0 == 0. {
                    (delta.1, 0.)
                } else {
                    delta
                };
                if let Some((x, y)) = cursor
                    && let Some(offset) = self.scene.scroll(x, y, delta, smooth)
                {
                    crate::diagnostics::line(format_args!("Scroll offset={offset}"));
                    display.window.request_redraw();
                }
            }
            WindowEvent::CursorMoved { position, .. } => {
                self.cursor = Some(position);
                #[cfg(feature = "runtime")]
                if let Some(pan) = &mut display.pan {
                    let p = position.to_logical::<f32>(display.viewport.map_or(1., |v| v.scale));
                    if self
                        .scene
                        .move_pan(pan, p.x, p.y, std::time::Instant::now())
                        .is_none()
                        && let Some(pan) = display.pan.take()
                    {
                        self.scene.interrupt_pan(pan);
                    }
                    display.window.request_redraw();
                    return;
                }
                #[cfg(feature = "runtime")]
                if let Some(drag) = display.thumb {
                    let p = position.to_logical::<f32>(display.viewport.map_or(1., |v| v.scale));
                    if !display.interactive || self.scene.move_thumb(drag, p.x, p.y).is_none() {
                        display.thumb = None;
                    } else {
                        display.window.request_redraw();
                    }
                    return;
                }
                #[cfg(feature = "runtime")]
                if self.capture.is_none() && display.interactive {
                    let p = position.to_logical::<f32>(display.viewport.map_or(1., |v| v.scale));
                    let track = self.scene.hover_track(p.x, p.y);
                    if track != display.track {
                        display.track = track;
                        display.window.request_redraw();
                    }
                }
                #[cfg(feature = "runtime")]
                if let Some(capture) = self.capture
                    && display.interactive
                {
                    let p = position.to_logical::<f32>(display.viewport.map_or(1., |v| v.scale));
                    if let Some(input) = self.scene.input(capture.tag, p.x, p.y) {
                        self.capture = Some(input);
                        match self.scene.point_selection(input, true, false) {
                            Ok(true) => display.window.request_redraw(),
                            Ok(false) => {}
                            Err(reason) => {
                                self.error = Some(reason.into());
                                events.exit();
                                return;
                            }
                        }
                        let mut motion = input;
                        motion.phase = 13;
                        self.dispatch(events, motion);
                    }
                }
            }
            WindowEvent::CursorLeft { .. } | WindowEvent::Focused(false) => {
                #[cfg(feature = "runtime")]
                if matches!(ev, WindowEvent::Focused(false)) && self.live {
                    display.set_ime_target(None);
                    if self.scene.clear_selection(None) {
                        display.window.request_redraw();
                    }
                    match self.scene.focus(None) {
                        Ok(true) => display.window.request_redraw(),
                        Ok(false) => {}
                        Err(reason) => {
                            self.error = Some(reason.into());
                            events.exit();
                            return;
                        }
                    }
                }
                if !events.is_wayland() || matches!(ev, WindowEvent::CursorLeft { .. }) {
                    self.cursor = None;
                    #[cfg(feature = "runtime")]
                    {
                        display.track = None;
                    }
                }
                self.cancel_capture(events);
                #[cfg(feature = "runtime")]
                if matches!(ev, WindowEvent::Focused(false))
                    && let Some(display) = &mut self.display
                {
                    display.editing.modifiers = Default::default();
                    display.editing.menu_key = None;
                }
            }
            WindowEvent::MouseInput {
                button: MouseButton::Left,
                state,
                ..
            } => {
                let hit = cursor.and_then(|(x, y)| self.scene.hit(x, y));
                #[cfg(feature = "runtime")]
                let modifiers = display.editing.modifiers;
                match state {
                    ElementState::Pressed => {
                        #[cfg(feature = "runtime")]
                        if let Some(tag) = hit
                            && let Some((x, y)) = cursor
                            && self.capture.is_none()
                            && let Some(drag) = self.scene.grab_thumb(tag, x, y)
                        {
                            display.track = None;
                            display.thumb = Some(drag);
                            display.window.request_redraw();
                            return;
                        }
                        #[cfg(feature = "runtime")]
                        if self.scene.composing() {
                            display.set_ime_target(None);
                            display.window.request_redraw();
                        }
                        #[cfg(feature = "runtime")]
                        if self.scene.clear_selection(hit) {
                            display.window.request_redraw();
                        }
                        #[cfg(feature = "runtime")]
                        match self.scene.focus(hit) {
                            Ok(true) => display.window.request_redraw(),
                            Ok(false) => {}
                            Err(reason) => {
                                self.error = Some(reason.into());
                                events.exit();
                                return;
                            }
                        };
                        #[cfg(feature = "runtime")]
                        display.set_ime_target(self.scene.ime_target());
                        self.capture = hit
                            .and_then(|tag| cursor.and_then(|(x, y)| self.scene.input(tag, x, y)));
                        if let Some(input) = self.capture {
                            #[cfg(feature = "runtime")]
                            match self.scene.point_selection(
                                input,
                                display.editing.modifiers.shift_key(),
                                true,
                            ) {
                                Ok(true) => display.window.request_redraw(),
                                Ok(false) => {}
                                Err(reason) => {
                                    self.error = Some(reason.into());
                                    events.exit();
                                    return;
                                }
                            }
                            #[cfg(feature = "runtime")]
                            {
                                let mut pointer = self.scene.pointer(input, modifiers, true);
                                pointer.phase = 9;
                                self.dispatch(events, pointer);
                            }
                            self.dispatch(events, input);
                        }
                    }
                    ElementState::Released => {
                        let captured = self.capture.take();
                        if let Some(input) = captured.filter(|&input| self.scene.current(input)) {
                            let mut release = cursor
                                .and_then(|(x, y)| self.scene.input(input.tag, x, y))
                                .unwrap_or(input);
                            #[cfg(feature = "runtime")]
                            {
                                let hovered = hit.and_then(|tag| {
                                    cursor.and_then(|(x, y)| self.scene.input(tag, x, y))
                                });
                                let mut pointer = self.scene.pointer(
                                    hovered.unwrap_or(release),
                                    modifiers,
                                    false,
                                );
                                pointer.phase = 10;
                                self.dispatch(events, pointer);
                                if hovered.is_none() {
                                    pointer.phase = 8;
                                    self.dispatch(events, pointer);
                                }
                            }
                            release.phase = if self.scene.related(input.tag, hit) {
                                2
                            } else {
                                3
                            };
                            self.dispatch(events, release);
                        }
                        if std::env::args().any(|a| a == "--exit-on-release") {
                            events.exit()
                        }
                    }
                }
            }
            _ => {}
        }
        #[cfg(feature = "runtime")]
        if update_hover
            && self.live
            && let Some(display) = self.display.as_mut()
            && display.interactive
            && let Some(input) = display.hover(&self.scene, self.cursor, self.capture.is_some())
        {
            self.dispatch(events, input);
        }
    }
}
pub fn probe() -> Result<(), Box<dyn Error>> {
    let scene = layout_probe(1)?.remove(0);
    let mut app = Desktop {
        #[cfg(feature = "runtime")]
        proxy: None,
        #[cfg(feature = "runtime")]
        downloads: Default::default(),
        #[cfg(feature = "runtime")]
        startup: None,
        display: None,
        scene,
        cursor: None,
        capture: None,
        live: false,
        shown: false,
        error: None,
    };
    EventLoop::with_user_event().build()?.run_app(&mut app)?;
    if let Some(error) = app.error {
        return Err(error);
    }
    Ok(())
}

#[cfg(feature = "runtime")]
unsafe extern "C" {
    fn fb_dispatch_input(input: *const Input) -> i32;
    fn fb_request_stop(status: i32) -> i32;
    fn fb_restart_surface() -> i32;
    fn fb_js_redraw(epoch: u64) -> i32;
    fn fb_dev_shortcut(function_key: u32) -> i32;
    fn fb_window_resize(viewport: Viewport) -> i32;
    fn fb_window_focus(active: i32) -> i32;
}
#[cfg(feature = "runtime")]
#[derive(Default)]
pub(crate) struct Live {
    events: Option<winit::event_loop::EventLoopProxy<Event>>,
    thread: Option<std::thread::JoinHandle<bool>>,
}
#[cfg(feature = "runtime")]
impl Live {
    pub fn request_redraw(&self, epoch: u64) -> bool {
        self.events
            .as_ref()
            .is_some_and(|p| p.send_event(Event::Redraw(epoch)).is_ok())
    }
    pub fn send(&mut self, update: Update) -> Result<(), ()> {
        if let Some(proxy) = &self.events {
            return proxy.send_event(Event::Mount(update)).map_err(|_| ());
        }
        if !crate::motion::enabled() {
            return Err(());
        }
        self.start(Some(update), None)
    }
    pub fn open(&mut self) -> Result<Viewport, ()> {
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        self.start(None, Some(tx))?;
        rx.recv_timeout(std::time::Duration::from_secs(5))
            .map_err(|_| ())
    }
    pub fn reset_surface(&self) -> bool {
        self.events
            .as_ref()
            .is_none_or(|p| p.send_event(Event::ResetSurface).is_ok())
    }
    pub fn image_query(&self, token: u64, uri: std::sync::Arc<str>) -> bool {
        self.events
            .as_ref()
            .is_some_and(|p| p.send_event(Event::ImageQuery(token, uri)).is_ok())
    }
    pub fn set_refreshing(&self, epoch: u64, generation: u64, tag: i32, refreshing: bool) -> bool {
        self.events.as_ref().is_some_and(|p| {
            p.send_event(Event::Refreshing(epoch, generation, tag, refreshing))
                .is_ok()
        })
    }
    pub fn show_alert(&self, alert: crate::scene::Alert) -> bool {
        self.events
            .as_ref()
            .is_some_and(|p| p.send_event(Event::Alert(alert)).is_ok())
    }
    pub fn dismiss_sheet(&self, epoch: u64, request: u64) -> bool {
        self.events
            .as_ref()
            .is_some_and(|p| p.send_event(Event::DismissSheet(epoch, request)).is_ok())
    }
    pub fn set_text(&self, command: TextCommand) -> bool {
        self.events
            .as_ref()
            .is_some_and(|p| p.send_event(Event::SetText(command)).is_ok())
    }
    pub fn scroll_to(&self, command: ScrollCommand) -> bool {
        self.events
            .as_ref()
            .is_some_and(|p| p.send_event(Event::ScrollTo(command)).is_ok())
    }
    pub fn layout_ready(&self) -> bool {
        self.events
            .as_ref()
            .is_some_and(|p| p.send_event(Event::LayoutReady).is_ok())
    }
    fn start(
        &mut self,
        first: Option<Update>,
        startup: Option<std::sync::mpsc::SyncSender<Viewport>>,
    ) -> Result<(), ()> {
        if self.thread.is_some() {
            return Err(());
        }
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        self.thread = Some(std::thread::spawn(move || {
            let run = || -> Result<bool, Box<dyn Error>> {
                let mut builder = EventLoop::with_user_event();
                if !crate::motion::enabled() {
                    use winit::platform::x11::EventLoopBuilderExtX11;
                    builder.with_any_thread(true);
                } else if !crate::motion::virtual_x11() {
                    use winit::platform::wayland::EventLoopBuilderExtWayland;
                    builder.with_wayland().with_any_thread(true);
                } else {
                    use winit::platform::x11::EventLoopBuilderExtX11;
                    builder.with_x11().with_any_thread(true);
                }
                let events = builder.build()?;
                tx.send(events.create_proxy())?;
                let mut scene = Scene::new(1);
                if first.is_some_and(|update| !update.mount(&mut scene)) {
                    return Err("First mount failed".into());
                }
                let mut app = Desktop {
                    proxy: Some(events.create_proxy()),
                    downloads: Default::default(),
                    startup,
                    display: None,
                    scene,
                    cursor: None,
                    capture: None,
                    live: true,
                    shown: false,
                    error: None,
                };
                events.run_app(&mut app)?;
                if let Some(e) = app.error {
                    return Err(e);
                }
                let closed = app.display.is_some_and(|d| d.closing);
                Ok((app.shown || closed) && app.scene.empty())
            };
            let ok = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(run)) {
                Ok(Ok(shown)) => shown,
                Ok(Err(e)) => {
                    crate::diagnostics::line(format_args!("Window: {e}"));
                    false
                }
                Err(_) => false,
            };
            *PROXY.lock().unwrap_or_else(|e| e.into_inner()) = None;
            PICKER_PARENT.store(0, std::sync::atomic::Ordering::Release);
            if !ok {
                unsafe { fb_request_stop(1) };
            }
            ok
        }));
        self.events = Some(rx.recv().map_err(|_| ())?);
        Ok(())
    }
    pub fn finish(mut self) -> bool {
        if let Some(events) = self.events.take() {
            let _ = events.send_event(Event::Stop);
        }
        self.thread
            .take()
            .is_some_and(|t| t.join().unwrap_or(false))
    }
}
