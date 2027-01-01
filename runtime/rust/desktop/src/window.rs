use serde_json::{Value, json};
use softbuffer::{Context, Surface};
use std::io::{self, BufRead, Read, Write};
use std::num::NonZeroU32;
use std::path::PathBuf;
use std::rc::Rc;
use std::time::{Duration, Instant};
use unikit_renderer::{
    Renderer,
    input::{ImeInput, InputCommand, InputEvent, Key, KeyInput, Modifiers},
    scroll::Press,
};
use winit::application::ApplicationHandler;
use winit::dpi::{LogicalPosition, LogicalSize};
use winit::event::{
    ElementState, Ime as WinitIme, KeyEvent, MouseButton, MouseScrollDelta, WindowEvent,
};
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop};
use winit::keyboard::{Key as WinitKey, ModifiersState, NamedKey};
use winit::window::{ImePurpose, Theme, Window, WindowId};

const MAX_MESSAGE: u64 = 8 * 1024 * 1024;
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn send(event: Value) -> Result<()> {
    let mut out = io::stdout().lock();
    serde_json::to_writer(&mut out, &event)?;
    out.write_all(b"\n")?;
    out.flush()?;
    Ok(())
}

fn read_message(input: &mut impl BufRead) -> Result<Option<Value>> {
    let mut line = Vec::new();
    if input.take(MAX_MESSAGE + 1).read_until(b'\n', &mut line)? == 0 {
        return Ok(None);
    }
    if line.len() as u64 > MAX_MESSAGE || line.last() != Some(&b'\n') {
        return Err("invalid or oversized frame message".into());
    }
    Ok(Some(serde_json::from_slice(&line)?))
}

fn parse_input_command(message: &Value) -> Result<(i32, InputCommand)> {
    let tag = message["tag"]
        .as_i64()
        .and_then(|t| i32::try_from(t).ok())
        .ok_or("invalid inputCommand tag")?;
    let command = match message["command"].as_str() {
        Some("focus") => InputCommand::Focus,
        Some("blur") => InputCommand::Blur,
        Some("setTextAndSelection") => {
            let args = message["args"]
                .as_array()
                .ok_or("missing setTextAndSelection args")?;
            let event_count = args
                .first()
                .and_then(Value::as_i64)
                .and_then(|n| i32::try_from(n).ok())
                .ok_or("invalid setTextAndSelection eventCount")?;
            let text = args.get(1).and_then(Value::as_str).map(str::to_owned);
            let start = args
                .get(2)
                .and_then(Value::as_i64)
                .and_then(|n| i32::try_from(n).ok());
            let end = args
                .get(3)
                .and_then(Value::as_i64)
                .and_then(|n| i32::try_from(n).ok());
            InputCommand::SetTextAndSelection {
                event_count,
                text,
                start,
                end,
            }
        }
        _ => return Err("unknown inputCommand".into()),
    };
    Ok((tag, command))
}

fn parse_ime_message(message: &Value) -> Result<Vec<ImeInput>> {
    let mut actions = Vec::new();
    if let Some(commit) = message.get("commit").and_then(Value::as_str) {
        actions.push(ImeInput::Commit(commit.to_owned()));
    }
    if let Some(preedit) = message.get("preedit").and_then(Value::as_str) {
        let cursor = message
            .get("cursor")
            .and_then(Value::as_array)
            .and_then(|arr| {
                let start = arr.first()?.as_u64()? as usize;
                let end = arr
                    .get(1)
                    .and_then(Value::as_u64)
                    .map_or(start, |v| v as usize);
                Some((start, end))
            });
        actions.push(ImeInput::Preedit {
            text: preedit.to_owned(),
            cursor,
        });
    }
    if actions.is_empty() {
        if message["disabled"] == true {
            actions.push(ImeInput::Disabled);
        } else if message["enabled"] == true {
            actions.push(ImeInput::Enabled);
        } else {
            return Err("invalid ime message".into());
        }
    }
    Ok(actions)
}

fn parse_key_message(message: &Value) -> Result<KeyInput> {
    let raw_key = message["key"].as_str().ok_or("missing key name")?;
    let key = match raw_key {
        "Enter" | "\n" => Key::Enter,
        "Backspace" => Key::Backspace,
        "Delete" => Key::Delete,
        "ArrowLeft" => Key::ArrowLeft,
        "ArrowRight" => Key::ArrowRight,
        "ArrowUp" => Key::ArrowUp,
        "ArrowDown" => Key::ArrowDown,
        "Home" => Key::Home,
        "End" => Key::End,
        "Tab" | "\t" => Key::Tab,
        "Escape" => Key::Escape,
        "Space" => Key::Character(" ".into()),
        other => Key::Character(other.to_owned()),
    };
    let text = message["text"]
        .as_str()
        .map(str::to_owned)
        .or_else(|| match &key {
            Key::Character(s) => Some(s.clone()),
            _ => None,
        });
    let modifiers = Modifiers {
        shift: message["shift"] == true,
        control: message["ctrl"] == true || message["control"] == true,
        alt: message["alt"] == true,
        super_key: message["meta"] == true || message["super"] == true,
    };
    Ok(KeyInput {
        key,
        text,
        modifiers,
    })
}

fn key_from_winit(event: &KeyEvent, mods: ModifiersState) -> Option<KeyInput> {
    let modifiers = Modifiers {
        shift: mods.shift_key(),
        control: mods.control_key(),
        alt: mods.alt_key(),
        super_key: mods.super_key(),
    };
    let key = match &event.logical_key {
        WinitKey::Named(NamedKey::Enter) => Key::Enter,
        WinitKey::Named(NamedKey::Backspace) => Key::Backspace,
        WinitKey::Named(NamedKey::Delete) => Key::Delete,
        WinitKey::Named(NamedKey::ArrowLeft) => Key::ArrowLeft,
        WinitKey::Named(NamedKey::ArrowRight) => Key::ArrowRight,
        WinitKey::Named(NamedKey::ArrowUp) => Key::ArrowUp,
        WinitKey::Named(NamedKey::ArrowDown) => Key::ArrowDown,
        WinitKey::Named(NamedKey::Home) => Key::Home,
        WinitKey::Named(NamedKey::End) => Key::End,
        WinitKey::Named(NamedKey::Tab) => Key::Tab,
        WinitKey::Named(NamedKey::Escape) => Key::Escape,
        WinitKey::Named(NamedKey::Space) => Key::Character(" ".into()),
        WinitKey::Character(s) => Key::Character(s.to_string()),
        _ => {
            let text = event.text.as_deref()?;
            if text.is_empty() {
                return None;
            }
            Key::Character(text.to_owned())
        }
    };
    let text = event
        .text
        .as_deref()
        .map(str::to_owned)
        .or_else(|| match &key {
            Key::Character(s) => Some(s.clone()),
            _ => None,
        });
    Some(KeyInput {
        key,
        text,
        modifiers,
    })
}

fn ime_from_winit(ime: WinitIme) -> ImeInput {
    match ime {
        WinitIme::Enabled => ImeInput::Enabled,
        WinitIme::Preedit(text, cursor) => ImeInput::Preedit { text, cursor },
        WinitIme::Commit(text) => ImeInput::Commit(text),
        WinitIme::Disabled => ImeInput::Disabled,
    }
}

struct ClipboardEdit {
    serial: u64,
    target: (i32, i32, usize, usize),
    cut: bool,
}

fn window_dimension(key: &str, default: u32) -> u32 {
    std::env::var(key)
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|v| (1..=16384).contains(v))
        .unwrap_or(default)
}

fn window_fixed() -> bool {
    matches!(std::env::var("UNIKIT_WINDOW_FIXED").as_deref(), Ok("1") | Ok("true"))
}

struct Display {
    window: Rc<Window>,
    surface: Surface<Rc<Window>, Rc<Window>>,
    renderer: Renderer,
    ready: bool,
    assets: Option<PathBuf>,
    dimensions: LogicalSize<u32>,
    cursor: Option<LogicalPosition<f32>>,
    pressed: Press,
    modifiers: ModifiersState,
    ime_tag: Option<i32>,
    ime_rect: Option<[i32; 4]>,
    next_frame: Option<Instant>,
    clipboard_serial: u64,
    clipboard_edit: Option<ClipboardEdit>,
    fixed: bool,
    initial_size: LogicalSize<u32>,
    revision: u64,
}

impl Display {
    fn new(events: &ActiveEventLoop) -> Result<Self> {
        let title = std::env::args().nth(1).unwrap_or_else(|| "UniKit".into());
        let initial_size = LogicalSize::new(
            window_dimension("UNIKIT_WINDOW_WIDTH", 800),
            window_dimension("UNIKIT_WINDOW_HEIGHT", 600),
        );
        let fixed = window_fixed();
        let attributes = Window::default_attributes()
            .with_visible(
                std::env::args_os().nth(3).as_deref() != Some(std::ffi::OsStr::new("--hidden")),
            )
            .with_title(title)
            .with_inner_size(initial_size)
            .with_resizable(!fixed);
        let window = Rc::new(events.create_window(attributes)?);
        let context = Context::new(window.clone())?;
        let surface = Surface::new(&context, window.clone())?;
        let mut display = Self {
            window,
            surface,
            renderer: Renderer::default(),
            ready: false,
            assets: std::env::args_os().nth(2).map(PathBuf::from),
            dimensions: LogicalSize::new(0, 0),
            cursor: None,
            pressed: Press::default(),
            modifiers: ModifiersState::empty(),
            ime_tag: None,
            ime_rect: None,
            next_frame: None,
            clipboard_serial: 0,
            clipboard_edit: None,
            fixed,
            initial_size,
            revision: 0,
        };
        if let Some(root) = std::env::var_os("UNIKIT_IMAGE_CACHE") {
            display.renderer.images.set_remote_root(root.into());
        }
        display.resize()?;
        Ok(display)
    }

    fn sync_ime(&mut self) {
        let area = self.ready.then(|| self.renderer.ime_area()).flatten();
        let tag = area.map(|r| r.tag);
        if self.ime_tag != tag {
            self.window.set_ime_allowed(false);
            if tag.is_some() {
                self.window.set_ime_allowed(true);
                self.window.set_ime_purpose(ImePurpose::Normal);
            }
            self.ime_tag = tag;
            self.ime_rect = None;
        }
        if let Some(rect) = area {
            let rounded = [
                rect.x.round() as i32,
                rect.y.round() as i32,
                rect.width.max(1.0).round() as i32,
                rect.height.max(1.0).round() as i32,
            ];
            if self.ime_rect != Some(rounded) {
                self.window.set_ime_cursor_area(
                    LogicalPosition::new(rect.x, rect.y),
                    LogicalSize::new(rect.width.max(1.0), rect.height.max(1.0)),
                );
                self.ime_rect = Some(rounded);
            }
        }
    }

    fn key(&mut self, input: KeyInput) -> Result<()> {
        let mods = input.modifiers;
        let primary = if cfg!(target_os = "macos") {
            mods.super_key
        } else {
            mods.control
        };
        if primary
            && !mods.alt
            && let Key::Character(ch) = &input.key
        {
            let op = match ch.to_ascii_lowercase().as_str() {
                "c" => Some("copy"),
                "x" => Some("cut"),
                "v" => Some("paste"),
                _ => None,
            };
            if let Some(op) = op {
                let Some(target @ (tag, _, start, end)) = self.renderer.input_edit_target() else {
                    return Ok(());
                };
                let text = if op == "paste" {
                    None
                } else {
                    if self.renderer.focused_input_secure() || start == end {
                        return Ok(());
                    }
                    self.renderer
                        .input_text(tag)
                        .and_then(|s| s.get(start..end))
                };
                self.clipboard_serial += 1;
                let serial = self.clipboard_serial;
                if op != "copy" {
                    self.clipboard_edit = Some(ClipboardEdit {
                        serial,
                        target,
                        cut: op == "cut",
                    });
                }
                return send(json!({"type":"clipboard","op":op,"serial":serial,"text":text}));
            }
        }
        let (changed, events) = self.renderer.key_input(input)?;
        if changed {
            self.draw()?;
        }
        self.send_input_events(events)?;
        self.sync_ime();
        Ok(())
    }

    fn send_input_events(&self, events: Vec<InputEvent>) -> Result<()> {
        for event in events {
            send(event.to_ipc_json())?;
        }
        Ok(())
    }

    fn resize(&mut self) -> Result<()> {
        let scale = self.window.scale_factor();
        let size = self.window.inner_size().to_logical::<u32>(scale);
        if size.width == 0 || size.height == 0 {
            return Ok(());
        }
        self.dimensions = size;
        self.ready = false;
        self.pressed.cancel();
        self.renderer.pointer_up_input();
        let dark = self.window.theme().map(|theme| theme == Theme::Dark);
        send(
            json!({"type":"size", "width":size.width, "height":size.height, "scale":scale, "dark":dark}),
        )
    }

    fn draw(&mut self) -> Result<()> {
        if !self.ready {
            return Ok(());
        }
        let frame = self.renderer.frame();
        let size = self.window.inner_size();
        let (Some(w), Some(h)) = (NonZeroU32::new(size.width), NonZeroU32::new(size.height)) else {
            return Ok(());
        };
        self.surface.resize(w, h)?;
        let mut buffer = self.surface.buffer_mut()?;
        let (width, height) = (size.width as usize, size.height as usize);
        let (cols, rows) = (
            self.dimensions.width as usize,
            self.dimensions.height as usize,
        );
        if frame.pixels.len() != cols * rows {
            return Ok(());
        }
        if cols == width && rows == height {
            buffer.copy_from_slice(&frame.pixels);
        } else {
            for (y, line) in buffer.chunks_exact_mut(width).enumerate() {
                let start = (y * rows / height) * cols;
                for (x, pixel) in line.iter_mut().enumerate() {
                    *pixel = frame.pixels[start + x * cols / width];
                }
            }
        }
        self.window.pre_present_notify();
        buffer.present()?;
        Ok(())
    }

    fn target(&self, point: LogicalPosition<f32>) -> Option<i32> {
        if !self.ready {
            return None;
        }
        self.renderer.frame().hit(point.x, point.y)
    }

    fn click(&self, tag: i32) -> Result<()> {
        send(json!({"type":"click", "revision":self.revision, "tag":tag}))
    }

    fn scrolled(&mut self) -> Result<()> {
        self.pressed.cancel();
        self.sync_ime();
        self.window.request_redraw();
        send(
            json!({"type":"scroll", "revision":self.revision, "scrolls":self.renderer.frame().scrolls}),
        )
    }

    fn wheel(&mut self, x: f32, y: f32, delta: [f32; 2]) -> Result<()> {
        self.pressed.cancel();
        if self.ready && self.renderer.wheel(x, y, delta)? {
            self.scrolled()?;
        }
        Ok(())
    }

    fn receive(&mut self, message: Value) -> Result<()> {
        match message["type"].as_str() {
            Some("commit") => {
                let revision = message["revision"].as_u64().ok_or("missing revision")?;
                if revision <= self.revision {
                    return Err("out-of-order frame".into());
                }
                let LogicalSize { width, height } = self.dimensions;
                let before = self.cursor.and_then(|p| self.target(p));
                let frame = self.renderer.commit(
                    &message["tree"],
                    width,
                    height,
                    self.assets.as_deref(),
                )?;
                let boxes: Vec<_> = frame
                    .boxes
                    .iter()
                    .map(|b| json!([b.tag, b.x, b.y, b.width, b.height]))
                    .collect();
                let redraw = !self.ready || frame.damage.is_some();
                self.revision = revision;
                self.ready = true;
                if before != self.cursor.and_then(|p| self.target(p)) {
                    self.pressed.cancel();
                }
                if redraw {
                    self.draw()?;
                }
                let frame = self.renderer.frame();
                send(json!({"type":"layout", "revision":revision, "boxes":boxes,
                    "images":frame.images,"scrolls":frame.scrolls}))?;
                let input_events = self.renderer.take_input_events();
                self.send_input_events(input_events)?;
                self.sync_ime();
                Ok(())
            }
            Some("inputCommand") => {
                let (tag, command) = parse_input_command(&message)?;
                if !self.ready {
                    return Ok(());
                }
                let (changed, events) = self.renderer.input_command(tag, command)?;
                if changed {
                    self.draw()?;
                }
                self.send_input_events(events)?;
                self.sync_ime();
                Ok(())
            }
            Some("ime") => {
                let actions = parse_ime_message(&message)?;
                if !self.ready {
                    return Ok(());
                }
                let mut changed = false;
                let mut all_events = Vec::new();
                for action in actions {
                    let (dirty, events) = self.renderer.ime_input(action)?;
                    changed |= dirty;
                    all_events.extend(events);
                }
                if changed {
                    self.draw()?;
                }
                self.send_input_events(all_events)?;
                self.sync_ime();
                Ok(())
            }
            Some("key") => {
                let key = parse_key_message(&message)?;
                if !self.ready {
                    return Ok(());
                }
                self.key(key)
            }
            Some("clipboardResult") => {
                if self
                    .clipboard_edit
                    .as_ref()
                    .is_none_or(|e| Some(e.serial) != message["serial"].as_u64())
                {
                    return Ok(());
                }
                let edit = self.clipboard_edit.take().unwrap();
                if !self.ready
                    || message["ok"] != true
                    || self.renderer.input_edit_target() != Some(edit.target)
                {
                    return Ok(());
                }
                let text = if edit.cut {
                    ""
                } else {
                    let Some(text) = message["text"].as_str().filter(|s| !s.is_empty()) else {
                        return Ok(());
                    };
                    text
                };
                let (changed, events) = self.renderer.replace_selection(text)?;
                if changed {
                    self.draw()?;
                }
                self.send_input_events(events)?;
                self.sync_ime();
                Ok(())
            }
            Some("scrollTo") => {
                if message["revision"].as_u64() != Some(self.revision) {
                    return Ok(());
                }
                let tag = message["tag"]
                    .as_i64()
                    .and_then(|t| i32::try_from(t).ok())
                    .ok_or("invalid scroll target")?;
                let offset = if message["offset"].is_null() {
                    None
                } else {
                    Some(serde_json::from_value(message["offset"].clone())?)
                };
                if message["animated"] == true {
                    self.renderer.animate_scroll(tag, offset, Instant::now());
                } else if self.renderer.scroll_to(tag, offset)? {
                    self.scrolled()?;
                }
                Ok(())
            }
            Some("wheel") => {
                let [x, y] = serde_json::from_value(message["point"].clone())?;
                self.wheel(x, y, serde_json::from_value(message["delta"].clone())?)
            }
            Some("imageSize") => {
                let id = message["id"].as_u64().ok_or("missing image query id")?;
                let uri = message["uri"].as_str().ok_or("missing image uri")?;
                let (width, height) = self
                    .assets
                    .as_deref()
                    .and_then(|root| self.renderer.images.asset_size(root, uri))
                    .unwrap_or_default();
                send(json!({"type":"imageSize", "id":id, "width":width, "height":height}))
            }
            Some("click") => {
                let x = message["x"].as_f64().ok_or("missing x")? as f32;
                let y = message["y"].as_f64().ok_or("missing y")? as f32;
                if self.ready {
                    let (_, changed, events) = self.renderer.pointer_down_input(x, y, false)?;
                    self.renderer.pointer_up_input();
                    if changed {
                        self.draw()?;
                    }
                    self.send_input_events(events)?;
                    self.sync_ime();
                }
                if let Some(tag) = self.target(LogicalPosition::new(x, y)) {
                    self.click(tag)?;
                }
                Ok(())
            }
            Some("resize") => {
                let dimension = |v: &Value| {
                    v.as_u64()
                        .filter(|n| (1..=4096).contains(n))
                        .ok_or("invalid window size")
                };
                let size = LogicalSize::new(
                    dimension(&message["width"])? as u32,
                    dimension(&message["height"])? as u32,
                );
                if self.window.request_inner_size(size).is_some() {
                    self.resize()?;
                }
                Ok(())
            }
            _ => Err("unknown window message".into()),
        }
    }

    fn event(&mut self, event: WindowEvent) -> Result<()> {
        match event {
            WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
                self.resize()?;
            }
            WindowEvent::ThemeChanged(theme) => {
                send(json!({"type":"appearance", "dark": theme == Theme::Dark}))?;
            }
            WindowEvent::Focused(active) => {
                if !active {
                    self.clipboard_edit = None;
                    self.pressed.cancel();
                    self.renderer.pointer_up_input();
                    self.modifiers = ModifiersState::empty();
                }
                send(json!({"type":"focus", "active": active}))?;
            }
            WindowEvent::CursorMoved { position, .. } => {
                let point = position.to_logical(self.window.scale_factor());
                self.pressed.moved([point.x, point.y]);
                self.cursor = Some(point);
                if self.ready {
                    let (changed, events) = self.renderer.pointer_drag_input(point.x, point.y)?;
                    if changed {
                        self.window.request_redraw();
                    }
                    self.send_input_events(events)?;
                    self.sync_ime();
                }
            }
            WindowEvent::ModifiersChanged(modifiers) => self.modifiers = modifiers.state(),
            WindowEvent::KeyboardInput {
                event,
                is_synthetic: false,
                ..
            } if event.state == ElementState::Pressed => {
                let primary = if cfg!(target_os = "macos") {
                    self.modifiers.super_key()
                } else {
                    self.modifiers.control_key() && !self.modifiers.alt_key()
                };
                if primary
                    && self.modifiers.shift_key()
                    && matches!(&event.logical_key, WinitKey::Character(c) if c.eq_ignore_ascii_case("l"))
                {
                    self.fixed = !self.fixed;
                    self.window.set_resizable(!self.fixed);
                    if self.fixed {
                        let _ = self.window.request_inner_size(self.initial_size);
                    }
                    return Ok(());
                }
                if self.ready
                    && let Some(key) = key_from_winit(&event, self.modifiers)
                {
                    self.key(key)?;
                }
            }
            WindowEvent::Ime(ime) => {
                if self.ready {
                    let (changed, events) = self.renderer.ime_input(ime_from_winit(ime))?;
                    if changed {
                        self.window.request_redraw();
                    }
                    self.send_input_events(events)?;
                    self.sync_ime();
                }
            }
            WindowEvent::MouseWheel { delta, .. } => {
                let Some(point) = self.cursor else {
                    return Ok(());
                };
                let mut delta = match delta {
                    MouseScrollDelta::LineDelta(x, y) => [-x * 40., -y * 40.],
                    MouseScrollDelta::PixelDelta(p) => {
                        let p = p.to_logical::<f32>(self.window.scale_factor());
                        [-p.x, -p.y]
                    }
                };
                if self.modifiers.shift_key() && delta[0] == 0. {
                    delta.swap(0, 1);
                }
                self.wheel(point.x, point.y, delta)?;
            }
            WindowEvent::CursorLeft { .. } => {
                self.cursor = None;
                self.pressed.cancel();
                self.renderer.pointer_up_input();
            }
            WindowEvent::MouseInput {
                button: MouseButton::Left,
                state,
                ..
            } => {
                let hit = self.cursor.and_then(|p| self.target(p));
                if state == ElementState::Pressed {
                    if let Some(p) = self.cursor {
                        if self.ready {
                            let (_, changed, events) = self.renderer.pointer_down_input(
                                p.x,
                                p.y,
                                self.modifiers.shift_key(),
                            )?;
                            if changed {
                                self.window.request_redraw();
                            }
                            self.send_input_events(events)?;
                            self.sync_ime();
                        }
                        self.pressed.down(hit, [p.x, p.y]);
                    }
                } else {
                    self.renderer.pointer_up_input();
                    if let Some(tag) = self.pressed.up(hit) {
                        self.click(tag)?;
                    }
                }
            }
            WindowEvent::RedrawRequested => self.draw()?,
            _ => {}
        }
        Ok(())
    }
}

type Message = std::result::Result<Option<Value>, String>;

#[derive(Default)]
struct App {
    display: Option<Display>,
    error: Option<String>,
}

impl App {
    fn check(&mut self, events: &ActiveEventLoop, result: Result<()>) {
        if let Err(error) = result {
            self.error = Some(error.to_string());
            events.exit();
        }
    }
}

impl ApplicationHandler<Message> for App {
    fn resumed(&mut self, events: &ActiveEventLoop) {
        if self.display.is_none() {
            match Display::new(events) {
                Ok(display) => self.display = Some(display),
                Err(error) => self.check(events, Err(error)),
            }
        }
    }

    fn window_event(&mut self, events: &ActiveEventLoop, _: WindowId, event: WindowEvent) {
        if matches!(event, WindowEvent::CloseRequested) {
            events.exit();
        } else if let Some(display) = &mut self.display {
            let result = display.event(event);
            self.check(events, result);
        }
    }

    fn memory_warning(&mut self, _: &ActiveEventLoop) {
        if let Some(display) = &mut self.display {
            display.renderer.images.clear();
        }
    }

    fn about_to_wait(&mut self, events: &ActiveEventLoop) {
        let Some(display) = &mut self.display else {
            return;
        };
        let now = Instant::now();
        if display.next_frame.is_some_and(|deadline| now >= deadline) {
            display.next_frame = None;
            match display.renderer.advance(now) {
                Ok(false) => {}
                Ok(true) => {
                    if let Err(e) = display.scrolled() {
                        return self.check(events, Err(e));
                    }
                }
                Err(e) => return self.check(events, Err(e.into())),
            }
        }
        let flow = if display.renderer.animating() {
            let deadline = display
                .next_frame
                .get_or_insert_with(|| now + Duration::from_millis(16));
            ControlFlow::WaitUntil(*deadline)
        } else {
            display.next_frame = None;
            ControlFlow::Wait
        };
        events.set_control_flow(flow);
    }

    fn user_event(&mut self, events: &ActiveEventLoop, event: Message) {
        let result = match event {
            Ok(None) => return events.exit(),
            Err(error) => Err(error.into()),
            Ok(Some(message)) => match &mut self.display {
                Some(display) => display.receive(message),
                None => Err("window unavailable".into()),
            },
        };
        self.check(events, result);
    }
}

pub fn run() -> Result<()> {
    let events = EventLoop::<Message>::with_user_event().build()?;
    let proxy = events.create_proxy();
    std::thread::spawn(move || {
        let mut stdin = io::stdin().lock();
        loop {
            let message = read_message(&mut stdin).map_err(|error| error.to_string());
            let done = !matches!(message, Ok(Some(_)));
            if proxy.send_event(message).is_err() || done {
                break;
            }
        }
    });
    let mut app = App::default();
    events.run_app(&mut app)?;
    if let Some(error) = app.error {
        return Err(error.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn input_requires_a_complete_bounded_frame() {
        let mut input = &b"[]\n{}\n"[..];
        assert_eq!(read_message(&mut input).unwrap(), Some(json!([])));
        assert_eq!(read_message(&mut input).unwrap(), Some(json!({})));
        assert!(read_message(&mut input).unwrap().is_none());
        assert!(read_message(&mut &b"[]"[..]).is_err());
        assert!(read_message(&mut io::BufReader::new(io::repeat(b' '))).is_err());
    }

    #[test]
    fn parses_input_commands_and_ime_and_key_ipc() {
        assert_eq!(
            parse_input_command(
                &json!({"type":"inputCommand","tag":4,"command":"focus","args":[]})
            )
            .unwrap(),
            (4, InputCommand::Focus)
        );
        assert_eq!(
            parse_input_command(&json!({"type":"inputCommand","tag":4,"command":"blur","args":[]}))
                .unwrap(),
            (4, InputCommand::Blur)
        );
        assert_eq!(
            parse_input_command(&json!({
                "type":"inputCommand",
                "tag":4,
                "command":"setTextAndSelection",
                "args":[3, "서울", 1, 2]
            }))
            .unwrap(),
            (
                4,
                InputCommand::SetTextAndSelection {
                    event_count: 3,
                    text: Some("서울".into()),
                    start: Some(1),
                    end: Some(2),
                }
            )
        );
        assert_eq!(
            parse_input_command(&json!({
                "type":"inputCommand",
                "tag":4,
                "command":"setTextAndSelection",
                "args":[2, null, 0, 0]
            }))
            .unwrap(),
            (
                4,
                InputCommand::SetTextAndSelection {
                    event_count: 2,
                    text: None,
                    start: Some(0),
                    end: Some(0),
                }
            )
        );
        assert_eq!(
            parse_ime_message(&json!({"type":"ime","preedit":"한"})).unwrap(),
            vec![ImeInput::Preedit {
                text: "한".into(),
                cursor: None,
            }]
        );
        assert_eq!(
            parse_ime_message(&json!({"type":"ime","commit":"한글"})).unwrap(),
            vec![ImeInput::Commit("한글".into())]
        );
        assert_eq!(
            parse_ime_message(&json!({"type":"ime","commit":"한","preedit":"ㄱ","cursor":[0,3]}))
                .unwrap(),
            vec![
                ImeInput::Commit("한".into()),
                ImeInput::Preedit {
                    text: "ㄱ".into(),
                    cursor: Some((0, 3)),
                }
            ]
        );
        assert_eq!(
            parse_key_message(&json!({"type":"key","key":"Enter","shift":true})).unwrap(),
            KeyInput {
                key: Key::Enter,
                text: None,
                modifiers: Modifiers {
                    shift: true,
                    ..Modifiers::default()
                },
            }
        );
        assert!(
            parse_input_command(&json!({"type":"inputCommand","tag":4,"command":"nope"})).is_err()
        );
        assert!(parse_ime_message(&json!({"type":"ime"})).is_err());
    }
}
