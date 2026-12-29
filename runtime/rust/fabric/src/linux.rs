#[path = "../../clay/src/sdk.rs"]
mod sdk;

use base64::{Engine, engine::general_purpose::STANDARD};
use sdk::{Frame, Task, View};
use serde_json::{Value, json};
use softbuffer::{Context, Surface};
use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::env;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdout, Command, Stdio};
use std::rc::Rc;
use std::sync::mpsc::{SyncSender, sync_channel};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use winit::application::ApplicationHandler;
use winit::dpi::{LogicalSize, PhysicalPosition};
use winit::event::{Ime, MouseButton, MouseScrollDelta, WindowEvent};
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop, EventLoopProxy};
use winit::keyboard::{Key, ModifiersState};
use winit::window::{Theme, Window, WindowId};

pub(super) type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
type Pending = Arc<Mutex<Option<Value>>>;
pub(super) const LIMIT: usize = 8 * 1024 * 1024;
static PROXY: OnceLock<EventLoopProxy<Event>> = OnceLock::new();

pub(super) enum Event {
    Commit,
    ImeAllowed(bool),
    Output(Value),
    Frame,
    Task(Instant, Task),
    Failure(String),
    Close,
}

pub(super) fn dispatch(event: Event) {
    if let Some(proxy) = PROXY.get() {
        let _ = proxy.send_event(event);
    }
}

fn read(stdout: ChildStdout, pending: Pending) -> Result<()> {
    let mut input = BufReader::new(stdout);
    let mut line = Vec::new();
    loop {
        line.clear();
        if input
            .by_ref()
            .take(LIMIT as u64 + 1)
            .read_until(b'\n', &mut line)?
            == 0
        {
            return Ok(());
        }
        if line.len() > LIMIT || line.last() != Some(&b'\n') {
            return Err("Invalid Hermes frame length".into());
        }
        let message: Value = serde_json::from_slice(&line)?;
        match message["type"].as_str() {
            Some("commit") if message["tree"].is_array() => {
                let previous = pending.lock().unwrap().replace(message);
                if previous.is_none() {
                    dispatch(Event::Commit);
                }
            }
            Some("keyboard") => {
                let active = message["active"]
                    .as_bool()
                    .ok_or("Invalid Hermes keyboard state")?;
                dispatch(Event::ImeAllowed(active));
            }
            _ => return Err("Invalid Hermes message".into()),
        }
    }
}

fn visible_image(
    node: &Value,
    image: unikit_assets::Raster,
) -> Option<(unikit_assets::Raster, String, &'static str)> {
    let [w, h, left, top, right, bottom]: [f64; 6] =
        serde_json::from_value(node["bounds"].clone()).ok()?;
    let resize = node["resize"].as_u64();
    if [left, top, right, bottom] == [0., 0., w, h] && resize != Some(3) {
        let mode = match resize {
            Some(1) => "aspectFit",
            Some(2) => "scaleToFill",
            _ => "aspectFill",
        };
        let style = format!("position:absolute;left:0px;top:0px;width:{w}px;height:{h}px;");
        return Some((image, style, mode));
    }
    let (iw, ih) = (f64::from(image.width), f64::from(image.height));
    let fit = (w / iw).min(h / ih);
    let (width, height) = match resize {
        Some(1) => (iw * fit, ih * fit),
        Some(2) => (w, h),
        Some(3) => {
            let scale = fit.min(node["scale"].as_f64()?.recip());
            (iw * scale, ih * scale)
        }
        _ => {
            let fill = (w / iw).max(h / ih);
            (iw * fill, ih * fill)
        }
    };
    let x = (w - width) / 2.0;
    let y = (h - height) / 2.0;
    let (x0, y0) = (x.max(left), y.max(top));
    let (x1, y1) = ((x + width).min(right), (y + height).min(bottom));
    if x1 <= x0 || y1 <= y0 {
        return None;
    }
    let cropped = image.crop(
        ((x0 - x) / width * iw).floor() as u32,
        ((y0 - y) / height * ih).floor() as u32,
        ((x1 - x) / width * iw).ceil().min(iw) as u32,
        ((y1 - y) / height * ih).ceil().min(ih) as u32,
    )?;
    let style = format!(
        "position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;",
        x0 - left,
        y0 - top,
        x1 - x0,
        y1 - y0
    );
    Some((cropped, style, "scaleToFill"))
}

fn mount_assets(message: &mut Value, root: &std::path::Path) -> Result<()> {
    let mut bytes = 32 * 1024 * 1024;
    let mut pixels = 16 * 1024 * 1024;
    let mut nodes: Vec<_> = message["tree"]
        .as_array_mut()
        .ok_or("Missing scene")?
        .iter_mut()
        .collect();
    while let Some(node) = nodes.pop() {
        if let Some(uri) = node.get("asset").and_then(Value::as_str) {
            let Some(image) = unikit_assets::raster(root, uri, bytes) else {
                continue;
            };
            let cost = image.bytes.len();
            bytes -= cost;
            if image.width * image.height > pixels {
                continue;
            }
            pixels -= image.width * image.height;
            let Some((image, style, mode)) = visible_image(node, image) else {
                continue;
            };
            let extra = image.bytes.len().saturating_sub(cost);
            if extra > bytes {
                continue;
            }
            bytes -= extra;
            node["kind"] = json!("image");
            node["style"] = Value::String(style);
            node["attrs"] = json!({"mode": mode, "src": format!("data:{};base64,{}", image.mime, STANDARD.encode(image.bytes))});
        }
        if let Some(children) = node.get_mut("children").and_then(Value::as_array_mut) {
            nodes.extend(children);
        }
    }
    Ok(())
}

struct Display {
    view: View,
    window: Rc<Window>,
    surface: Surface<Rc<Window>, Rc<Window>>,
    frame: Option<Frame>,
    size: (u32, u32, f64),
    mouse: Option<PhysicalPosition<f64>>,
    down: bool,
    modifiers: ModifiersState,
    input: SyncSender<Value>,
    next_commit: Instant,
}

impl Display {
    fn new(events: &ActiveEventLoop, title: &str, input: SyncSender<Value>) -> Result<Self> {
        let attrs = Window::default_attributes()
            .with_title(title)
            .with_inner_size(LogicalSize::new(800, 600));
        let window = Rc::new(events.create_window(attrs)?);
        let context = Context::new(window.clone())?;
        let surface = Surface::new(&context, window.clone())?;
        let view = View::new(800., 600., window.scale_factor() as f32)?;
        let mut display = Self {
            view,
            window,
            surface,
            frame: None,
            size: (0, 0, 0.),
            mouse: None,
            down: false,
            modifiers: ModifiersState::empty(),
            input,
            next_commit: Instant::now(),
        };
        display.resize()?;
        Ok(display)
    }

    fn send(&self, message: Value) -> Result<()> {
        self.input
            .try_send(message)
            .map_err(|err| format!("Hermes input: {err}"))?;
        Ok(())
    }

    fn resize(&mut self) -> Result<()> {
        let size = self.window.inner_size();
        let scale = self.window.scale_factor();
        let (w, h) = (size.width, size.height);
        if w == 0 || h == 0 || self.size == (w, h, scale) {
            return Ok(());
        }
        if w > 16384 || h > 16384 || w * h > 16_777_216 {
            return Err("Clay surface too large".into());
        }
        self.size = (w, h, scale);
        let LogicalSize { width, height } = size.to_logical::<f32>(scale);
        self.view.resize(width, height, scale as f32);
        self.send(json!({
            "type":"size", "width":width, "height":height, "scale":scale,
            "dark":self.window.theme()==Some(Theme::Dark)
        }))
    }

    fn draw(&mut self) -> Result<()> {
        let Some(frame) = self.frame.as_ref() else {
            return Ok(());
        };
        let (w, h, _) = self.size;
        if frame.width != w as usize || frame.height != h as usize {
            return Ok(());
        }
        self.surface.resize(w.try_into()?, h.try_into()?)?;
        let mut buffer = self.surface.buffer_mut()?;
        buffer.copy_from_slice(&frame.pixels);
        buffer.present()?;
        Ok(())
    }

    fn pointer(&self, phase: &str) -> Result<()> {
        if let Some(position) = self.mouse {
            let p = position.to_logical::<f64>(self.window.scale_factor());
            self.send(json!({"type":"pointer","phase":phase,"x":p.x,"y":p.y}))?;
        }
        Ok(())
    }

    fn cancel(&mut self) -> Result<()> {
        if self.down {
            self.down = false;
            self.pointer("cancel")?;
        }
        Ok(())
    }

    fn window_event(&mut self, event: WindowEvent) -> Result<()> {
        match event {
            WindowEvent::RedrawRequested => self.draw()?,
            WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => self.resize()?,
            WindowEvent::ThemeChanged(theme) => {
                self.send(json!({"type":"appearance","dark":theme==Theme::Dark}))?
            }
            WindowEvent::Focused(active) => {
                if !active {
                    self.modifiers = ModifiersState::empty();
                    self.cancel()?;
                }
                self.send(json!({"type":"focus","active":active}))?;
            }
            WindowEvent::ModifiersChanged(modifiers) => self.modifiers = modifiers.state(),
            WindowEvent::Ime(Ime::Preedit(text, _)) => {
                self.send(json!({"type":"preedit","text":text}))?
            }
            WindowEvent::Ime(Ime::Disabled) => self.send(json!({"type":"preedit","text":""}))?,
            WindowEvent::Ime(Ime::Commit(text)) => self.send(json!({"type":"ime","text":text}))?,
            WindowEvent::KeyboardInput {
                event,
                is_synthetic: false,
                ..
            } if event.state.is_pressed() => {
                if self.modifiers.super_key() {
                    return Ok(());
                }
                if self.modifiers.control_key() && !self.modifiers.alt_key() {
                    let Key::Character(c) = &event.logical_key else {
                        return Ok(());
                    };
                    let action = match c.to_ascii_lowercase().as_str() {
                        "a" => "SelectAll",
                        "c" => "Copy",
                        "x" => "Cut",
                        "v" => "Paste",
                        _ => return Ok(()),
                    };
                    return self.send(json!({"type":"key","key":action,"text":""}));
                }
                let key = match event.logical_key {
                    Key::Named(name) => format!("{name:?}"),
                    Key::Character(c) => c.to_string(),
                    _ => String::new(),
                };
                let text = event.text.as_deref().unwrap_or_default();
                self.send(
                    json!({"type":"key","key":key,"text":text,"shift":self.modifiers.shift_key()}),
                )?;
            }
            WindowEvent::CursorMoved { position, .. } => {
                self.mouse = Some(position);
                if self.down {
                    self.pointer("move")?;
                }
            }
            WindowEvent::CursorLeft { .. } => {
                self.cancel()?;
                self.mouse = None;
            }
            WindowEvent::MouseInput {
                button: MouseButton::Left,
                state,
                ..
            } if self.mouse.is_some() && self.down != state.is_pressed() => {
                self.down = state.is_pressed();
                self.pointer(if self.down { "down" } else { "up" })?;
            }
            WindowEvent::MouseWheel { delta, .. } => {
                if let Some(position) = self.mouse {
                    let scale = self.window.scale_factor();
                    let p = position.to_logical::<f64>(scale);
                    let (dx, dy) = match delta {
                        MouseScrollDelta::LineDelta(x, y) => (-x as f64 * 32., -y as f64 * 32.),
                        MouseScrollDelta::PixelDelta(d) => (-d.x / scale, -d.y / scale),
                    };
                    self.send(json!({"type":"wheel","x":p.x,"y":p.y,"dx":dx,"dy":dy}))?;
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn submit(&mut self, pending: &Pending, assets: &std::path::Path) -> Result<()> {
        let Some(mut message) = pending.lock().unwrap().take() else {
            return Ok(());
        };
        mount_assets(&mut message, assets)?;
        self.view.submit(&message)?;
        self.next_commit = Instant::now() + Duration::from_millis(16);
        Ok(())
    }
}

struct App {
    title: String,
    assets: std::path::PathBuf,
    input: SyncSender<Value>,
    pending: Pending,
    display: Option<Display>,
    tasks: BinaryHeap<Reverse<(Instant, Task)>>,
    failure: Option<String>,
}

impl App {
    fn handle(&mut self, event: Event) -> Result<()> {
        let display = self.display.as_mut().ok_or("Clay window unavailable")?;
        match event {
            Event::Commit => {}
            Event::ImeAllowed(active) => display.window.set_ime_allowed(active),
            Event::Output(value) => {
                return Err(format!("Unexpected Clay message: {}", value["type"]).into());
            }
            Event::Task(deadline, task) => self.tasks.push(Reverse((deadline, task))),
            Event::Frame => {
                if let Some(frame) = sdk::take_frame() {
                    display.frame = Some(frame);
                    display.window.request_redraw();
                }
            }
            Event::Failure(message) => return Err(message.into()),
            Event::Close => unreachable!(),
        }
        Ok(())
    }

    fn fail(&mut self, events: &ActiveEventLoop, err: Box<dyn std::error::Error>) {
        self.failure.get_or_insert_with(|| err.to_string());
        events.exit();
    }
}

impl ApplicationHandler<Event> for App {
    fn resumed(&mut self, events: &ActiveEventLoop) {
        if self.display.is_none() {
            match Display::new(events, &self.title, self.input.clone()) {
                Ok(display) => self.display = Some(display),
                Err(err) => self.fail(events, err),
            }
        }
    }

    fn window_event(&mut self, events: &ActiveEventLoop, _: WindowId, event: WindowEvent) {
        if matches!(event, WindowEvent::CloseRequested | WindowEvent::Destroyed) {
            events.exit();
        } else if let Some(display) = &mut self.display
            && let Err(err) = display.window_event(event)
        {
            self.fail(events, err);
        }
    }

    fn user_event(&mut self, events: &ActiveEventLoop, event: Event) {
        if matches!(event, Event::Close) {
            events.exit();
        } else if let Err(err) = self.handle(event) {
            self.fail(events, err);
        }
    }

    fn about_to_wait(&mut self, events: &ActiveEventLoop) {
        let Some(display) = &mut self.display else {
            return;
        };
        let now = Instant::now();
        if now >= display.next_commit
            && let Err(err) = display.submit(&self.pending, &self.assets)
        {
            return self.fail(events, err);
        }
        while let Some(Reverse((deadline, task))) = self.tasks.peek().copied() {
            if deadline > now {
                break;
            }
            self.tasks.pop();
            display.view.run(task);
        }
        let deadline = self
            .tasks
            .peek()
            .map(|t| t.0.0)
            .into_iter()
            .chain(
                self.pending
                    .lock()
                    .unwrap()
                    .is_some()
                    .then_some(display.next_commit),
            )
            .min();
        events.set_control_flow(deadline.map_or(ControlFlow::Wait, ControlFlow::WaitUntil));
    }
}

fn run(
    events: EventLoop<Event>,
    child: &mut Child,
    title: String,
    assets: std::path::PathBuf,
) -> Result<()> {
    let stdout = child.stdout.take().ok_or("Missing Hermes stdout")?;
    let mut stdin = child.stdin.take().ok_or("Missing Hermes stdin")?;
    let pending = Pending::default();
    let commits = pending.clone();
    thread::Builder::new().spawn(move || {
        dispatch(match read(stdout, commits) {
            Ok(()) => Event::Close,
            Err(err) => Event::Failure(format!("Hermes output: {err}")),
        });
    })?;
    let (input, messages) = sync_channel::<Value>(4096);
    thread::Builder::new().spawn(move || {
        for message in messages {
            let mut line = message.to_string().into_bytes();
            line.push(b'\n');
            if let Err(err) = stdin.write_all(&line) {
                dispatch(Event::Failure(format!("Hermes input: {err}")));
                break;
            }
        }
    })?;
    let mut app = App {
        title,
        assets,
        input,
        pending,
        display: None,
        tasks: BinaryHeap::new(),
        failure: None,
    };
    events.run_app(&mut app)?;
    if let Some(error) = app.failure {
        return Err(error.into());
    }
    Ok(())
}

fn reap(child: &mut Child) -> Result<()> {
    let deadline = Instant::now() + Duration::from_secs(1);
    loop {
        if let Some(status) = child.try_wait()? {
            if !status.success() {
                return Err(format!("Hermes exited with {status}").into());
            }
            return Ok(());
        }
        if Instant::now() >= deadline {
            child.kill()?;
            let status = child.wait()?;
            return Err(format!("Hermes shutdown timed out; terminated with {status}").into());
        }
        thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn forced_shutdown_is_not_success() {
    let mut child = Command::new("sleep").arg("10").spawn().unwrap();
    assert!(
        reap(&mut child)
            .unwrap_err()
            .to_string()
            .contains("timed out")
    );
    assert!(!child.try_wait().unwrap().unwrap().success());
}

fn prepare_storage(file: &std::path::Path) -> Result<()> {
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

pub(super) fn start() -> Result<()> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    if args.len() != 3 {
        return Err("Usage: unikit-fabric APP BUNDLE_DIR STORAGE_FILE".into());
    }
    let assets = std::path::Path::new(&args[1])
        .canonicalize()?
        .join("assets");
    let _fonts = unikit_assets::fonts::register(&assets, |_, _| {})?;
    prepare_storage(std::path::Path::new(&args[2]))?;
    let events = EventLoop::with_user_event().build()?;
    PROXY
        .set(events.create_proxy())
        .map_err(|_| "Already running")?;
    let executable =
        env::current_exe()?.with_file_name(format!("unikit-hermes{}", env::consts::EXE_SUFFIX));
    let mut command = Command::new(executable);
    command
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    {
        use rustix::process::{Signal, getpid, getppid, set_parent_process_death_signal};
        use std::os::unix::process::CommandExt;
        let parent = getpid();
        unsafe {
            command.pre_exec(move || {
                set_parent_process_death_signal(Some(Signal::KILL))?;
                if getppid() != Some(parent) {
                    return Err(std::io::ErrorKind::BrokenPipe.into());
                }
                Ok(())
            });
        }
    }
    let mut child = command
        .spawn()
        .map_err(|err| format!("Cannot start unikit-hermes: {err}"))?;
    let result = run(
        events,
        &mut child,
        args[0].to_string_lossy().into_owned(),
        assets,
    );
    let status = reap(&mut child);
    result.and(status)
}
