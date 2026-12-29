mod images;
mod sdk;

use sdk::{Frame, Task, View};
use serde_json::{Value, json};
use softbuffer::{Context, Surface};
use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::io::{self, BufRead, Read, Write};
use std::rc::Rc;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use winit::application::ApplicationHandler;
use winit::dpi::LogicalSize;
use winit::event::{ElementState, Ime, MouseButton, MouseScrollDelta, WindowEvent};
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop, EventLoopProxy};
use winit::keyboard::{Key, ModifiersState};
use winit::window::{Theme, Window, WindowId};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const LIMIT: usize = 8 * 1024 * 1024;
static PROXY: OnceLock<EventLoopProxy<Event>> = OnceLock::new();

enum Event {
    Input(Value),
    Output(Value),
    Keyboard(bool),
    Frame,
    Task(Instant, Task),
    Failure(String),
    Close,
}

fn dispatch(event: Event) {
    if let Some(proxy) = PROXY.get() {
        let _ = proxy.send_event(event);
    }
}

fn output(value: Value) -> Result<()> {
    let mut out = io::stdout().lock();
    serde_json::to_writer(&mut out, &value)?;
    out.write_all(b"\n")?;
    out.flush()?;
    Ok(())
}

fn read() -> Result<()> {
    let mut input = io::stdin().lock();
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
            return Err("Invalid Clay frame length".into());
        }
        dispatch(Event::Input(serde_json::from_slice(&line)?));
    }
}

struct Display {
    view: View,
    assets: images::Assets,
    window: Rc<Window>,
    surface: Surface<Rc<Window>, Rc<Window>>,
    frame: Option<Frame>,
    size: (u32, u32, f64),
    mouse: Option<[f64; 2]>,
    down: bool,
    modifiers: ModifiersState,
    revision: u64,
    waiting: Option<Instant>,
}

impl Display {
    fn new(events: &ActiveEventLoop) -> Result<Self> {
        let attrs = Window::default_attributes()
            .with_title(std::env::args().nth(1).unwrap_or_else(|| "UniKit".into()))
            .with_visible(std::env::args().nth(3).as_deref() != Some("--hidden"))
            .with_inner_size(LogicalSize::new(800, 600));
        let window = Rc::new(events.create_window(attrs)?);
        let context = Context::new(window.clone())?;
        let surface = Surface::new(&context, window.clone())?;
        let view = View::new(800., 600., window.scale_factor() as f32)?;
        let mut display = Self {
            view,
            assets: images::Assets::new(),
            window,
            surface,
            frame: None,
            size: (0, 0, 0.),
            mouse: None,
            down: false,
            modifiers: ModifiersState::empty(),
            revision: 0,
            waiting: None,
        };
        display.resize()?;
        Ok(display)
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
        output(
            json!({"type":"size","width":width,"height":height,"scale":scale,"dark":self.window.theme()==Some(Theme::Dark)}),
        )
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

    fn move_to(&mut self, point: [f64; 2]) {
        let phase = if self.mouse.is_none() {
            4
        } else if self.down {
            3
        } else {
            6
        };
        self.mouse = Some(point);
        self.view.pointer(phase, point, self.down, [0.; 2]);
    }

    fn press(&mut self, down: bool) {
        if let Some(point) = self.mouse
            && down != self.down
        {
            self.down = down;
            self.view
                .pointer(if down { 2 } else { 1 }, point, down, [0.; 2]);
        }
    }

    fn key(&mut self, key: &str, text: &str, shortcut: bool) -> Result<()> {
        if self.revision == 0 {
            return Ok(());
        }
        let op = if shortcut {
            match key.to_ascii_lowercase().as_str() {
                "a" => "all",
                "c" => "copy",
                "x" => "cut",
                "v" => "paste",
                _ => return Ok(()),
            }
        } else if key == "Enter" {
            "enter"
        } else {
            return self.view.key(key, text);
        };
        self.view.update(&json!({"type":"shortcut","op":op}))
    }

    fn window_event(&mut self, event: WindowEvent) -> Result<()> {
        match event {
            WindowEvent::RedrawRequested => self.draw()?,
            WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => self.resize()?,
            WindowEvent::ThemeChanged(theme) => {
                output(json!({"type":"appearance","dark":theme==Theme::Dark}))?
            }
            WindowEvent::Focused(active) => {
                if !active {
                    self.modifiers = ModifiersState::empty();
                }
                if !active && self.down {
                    if let Some(point) = self.mouse {
                        self.view.pointer(0, point, false, [0.; 2]);
                    }
                    self.down = false;
                }
                output(json!({"type":"focus","active":active}))?;
            }
            WindowEvent::ModifiersChanged(modifiers) => self.modifiers = modifiers.state(),
            WindowEvent::Ime(Ime::Commit(text)) => self.key("", &text, false)?,
            WindowEvent::KeyboardInput { event, .. } if event.state.is_pressed() => {
                let key = match event.logical_key {
                    Key::Named(name) => format!("{name:?}"),
                    Key::Character(c) => c.to_string(),
                    _ => String::new(),
                };
                let shortcut = if cfg!(target_os = "macos") {
                    self.modifiers.super_key()
                } else {
                    self.modifiers.control_key() && !self.modifiers.alt_key()
                };
                self.key(&key, event.text.as_deref().unwrap_or_default(), shortcut)?;
            }
            WindowEvent::CursorMoved { position, .. } => self.move_to([position.x, position.y]),
            WindowEvent::CursorLeft { .. } => {
                if let Some(point) = self.mouse.take() {
                    if self.down {
                        self.view.pointer(0, point, false, [0.; 2]);
                        self.down = false;
                    }
                    self.view.pointer(5, point, false, [0.; 2]);
                }
            }
            WindowEvent::MouseInput {
                button: MouseButton::Left,
                state,
                ..
            } => self.press(state == ElementState::Pressed),
            WindowEvent::MouseWheel { delta, .. } => {
                if let Some(point) = self.mouse {
                    let delta = match delta {
                        MouseScrollDelta::LineDelta(x, y) => {
                            [-x as f64 * 32. * self.size.2, -y as f64 * 32. * self.size.2]
                        }
                        MouseScrollDelta::PixelDelta(p) => [-p.x, -p.y],
                    };
                    self.view.pointer(6, point, self.down, delta);
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn input(&mut self, mut message: Value) -> Result<()> {
        let point = || -> Result<[f64; 2]> {
            Ok([
                message["x"].as_f64().ok_or("Missing x")? * self.size.2,
                message["y"].as_f64().ok_or("Missing y")? * self.size.2,
            ])
        };
        match message["type"].as_str() {
            Some("commit") => {
                if self.waiting.is_some() || message["revision"].as_u64() != Some(self.revision + 1)
                {
                    return Err("Bad Clay revision".into());
                }
                self.assets.prepare(&mut message)?;
                self.revision += 1;
                self.waiting = Some(Instant::now() + Duration::from_secs(15));
                self.view.update(&message)?;
            }
            Some("scrollTo") if self.revision > 0 => self.view.update(&message)?,
            Some("wheel") => {
                let point: [f64; 2] = serde_json::from_value(message["point"].take())?;
                let delta: [f64; 2] = serde_json::from_value(message["delta"].take())?;
                let point = point.map(|v| v * self.size.2);
                self.move_to(point);
                self.view
                    .pointer(6, point, self.down, delta.map(|v| v * self.size.2));
            }
            Some("click") => {
                self.move_to(point()?);
                self.press(true);
                self.press(false);
            }
            Some("sample") => {
                let [x, y] = point()?.map(|v| v as usize);
                let pixel = self
                    .frame
                    .as_ref()
                    .filter(|f| x < f.width && y < f.height)
                    .map(|f| f.pixels[y * f.width + x]);
                output(json!({"type":"sample","pixel":pixel}))?;
            }
            Some("resize") => {
                let width = message["width"].as_u64().ok_or("Bad width")?;
                let height = message["height"].as_u64().ok_or("Bad height")?;
                if width > 16384 || height > 16384 || width * height > 16_777_216 {
                    return Err("Bad dimensions".into());
                }
                let _ = self
                    .window
                    .request_inner_size(LogicalSize::new(width as u32, height as u32));
            }
            Some("imageSize") => {
                let (width, height) = self.assets.size(&message["uri"]);
                output(
                    json!({"type":"imageSize","id":message["id"],"width":width,"height":height}),
                )?;
            }
            Some("inputCommand" | "clipboardResult") if self.revision > 0 => {
                self.view.update(&message)?
            }
            Some("key") => self.key(
                message["key"].as_str().unwrap_or_default(),
                message["text"].as_str().unwrap_or_default(),
                message["meta"] == true || message["control"] == true,
            )?,
            Some("ime") => self
                .view
                .key("", message["commit"].as_str().ok_or("Expected IME commit")?)?,
            _ => return Err("Unknown Clay message".into()),
        }
        Ok(())
    }
}

#[derive(Default)]
struct App {
    display: Option<Display>,
    tasks: BinaryHeap<Reverse<(Instant, Task)>>,
    failure: Option<String>,
}

impl App {
    fn handle(&mut self, event: Event) -> Result<()> {
        let display = self.display.as_mut().ok_or("Clay window unavailable")?;
        match event {
            Event::Input(value) => display.input(value)?,
            Event::Keyboard(show) => display.window.set_ime_allowed(show),
            Event::Output(value) => {
                if value["type"] == "layout" {
                    display.waiting = None;
                }
                output(value)?;
            }
            Event::Task(deadline, task) => self.tasks.push(Reverse((deadline, task))),
            Event::Frame => {
                display.frame = sdk::take_frame();
                display.window.request_redraw();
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
            match Display::new(events) {
                Ok(display) => self.display = Some(display),
                Err(err) => self.fail(events, err),
            }
        }
    }
    fn window_event(&mut self, events: &ActiveEventLoop, _: WindowId, event: WindowEvent) {
        if matches!(event, WindowEvent::CloseRequested) {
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
        let Some(display) = &self.display else {
            return;
        };
        let now = Instant::now();
        if display.waiting.is_some_and(|deadline| now >= deadline) {
            return self.fail(events, "Clay layout timed out".into());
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
            .chain(display.waiting)
            .min();
        events.set_control_flow(deadline.map_or(ControlFlow::Wait, ControlFlow::WaitUntil));
    }
}

fn main() -> Result<()> {
    let events = EventLoop::with_user_event().build()?;
    PROXY
        .set(events.create_proxy())
        .map_err(|_| "Already running")?;
    std::thread::spawn(|| {
        dispatch(match read() {
            Ok(()) => Event::Close,
            Err(err) => Event::Failure(err.to_string()),
        })
    });
    let mut app = App::default();
    events.run_app(&mut app)?;
    if let Some(error) = app.failure {
        return Err(error.into());
    }
    Ok(())
}
