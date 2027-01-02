#[path = "images.rs"]
mod images;
#[path = "../../clay/src/sdk.rs"]
mod sdk;

use images::Images;

use base64::{Engine, engine::general_purpose::STANDARD};
use sdk::{Frame, Task, View};
use serde_json::{Value, json};
use softbuffer::{Context, Surface};
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};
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
    Image(u64, images::Request),
    ImageReady(u64, Option<(unikit_assets::Raster, Instant)>),
    Output(Value),
    Frame,
    Task(Instant, Task),
    Failure(String),
    Close,
}

#[derive(Default)]
struct Animations {
    next_id: u64,
    states: HashMap<String, AnimationState>,
}

struct AnimationState {
    frames: Vec<String>,
    durations: Vec<u32>,
    loops: Option<u32>,
    index: usize,
    plays: u32,
    deadline: Instant,
    finished: bool,
}

impl Animations {
    fn clear(&mut self) {
        self.states.clear();
        self.next_id = 0;
    }

    fn register(&mut self, image: &unikit_assets::Raster) -> Option<String> {
        let animation = image.animation.as_ref()?;
        if animation.frames.len() < 2 {
            return None;
        }
        let frames = animation
            .frames
            .iter()
            .map(|frame| format!("data:image/png;base64,{}", STANDARD.encode(&frame.bytes)))
            .collect();
        let durations = animation
            .frames
            .iter()
            .map(|frame| frame.duration_ms.max(1))
            .collect::<Vec<_>>();
        self.next_id = self.next_id.checked_add(1)?;
        let id = self.next_id.to_string();
        let deadline = Instant::now() + Duration::from_millis(u64::from(durations[0]));
        self.states.insert(
            id.clone(),
            AnimationState {
                frames,
                durations,
                loops: animation.loops,
                index: 0,
                plays: 0,
                deadline,
                finished: false,
            },
        );
        Some(id)
    }

    fn tick(&mut self, now: Instant) -> bool {
        let mut changed = false;
        for state in self.states.values_mut() {
            if state.finished {
                continue;
            }
            while now >= state.deadline {
                let next = state.index + 1;
                if next >= state.frames.len() {
                    state.plays = state.plays.saturating_add(1);
                    if state.loops.is_some_and(|loops| state.plays >= loops) {
                        state.finished = true;
                        break;
                    }
                    state.index = 0;
                    state.deadline += Duration::from_millis(u64::from(state.durations[0]));
                    changed = true;
                } else {
                    state.index = next;
                    state.deadline += Duration::from_millis(u64::from(state.durations[next]));
                    changed = true;
                }
            }
        }
        changed
    }

    fn deadline(&self) -> Option<Instant> {
        self.states
            .values()
            .filter(|state| !state.finished)
            .map(|state| state.deadline)
            .min()
    }

    fn apply(&self, tree: &mut Value) {
        fn visit(node: &mut Value, animations: &Animations) {
            match node {
                Value::Array(items) => {
                    for item in items {
                        visit(item, animations);
                    }
                }
                Value::Object(map) => {
                    if let Some(id) = map.get("unikitAnim").and_then(Value::as_str)
                        && let Some(state) = animations.states.get(id)
                        && let Some(attrs) = map.get_mut("attrs").and_then(Value::as_object_mut)
                    {
                        attrs.insert(
                            "src".to_owned(),
                            Value::String(state.frames[state.index].clone()),
                        );
                    }
                    if let Some(Value::Array(children)) = map.get_mut("children") {
                        for child in children {
                            visit(child, animations);
                        }
                    }
                }
                _ => {}
            }
        }
        visit(tree, self);
    }
}

fn apply_tree_patch(base: &mut Value, patch: &Value) {
    match patch {
        Value::Null => {}
        Value::Array(items) => {
            let Some(base_items) = base.as_array_mut() else {
                *base = patch.clone();
                return;
            };
            for (index, item) in items.iter().enumerate() {
                if item.is_null() {
                    continue;
                }
                if let Some(existing) = base_items.get_mut(index) {
                    apply_tree_patch(existing, item);
                } else {
                    base_items.push(item.clone());
                }
            }
        }
        Value::Object(fields) => {
            let Some(base_fields) = base.as_object_mut() else {
                *base = patch.clone();
                return;
            };
            for (key, value) in fields {
                if key == "children"
                    && value.is_array()
                    && let Some(children) = base_fields.get_mut("children")
                {
                    apply_tree_patch(children, value);
                } else {
                    base_fields.insert(key.clone(), value.clone());
                }
            }
        }
        _ => *base = patch.clone(),
    }
}

pub(super) fn dispatch(event: Event) {
    if let Some(proxy) = PROXY.get() {
        let _ = proxy.send_event(event);
    }
}

enum Slot {
    Raw,
    Asset,
    Branch(Slots),
}

impl Slot {
    fn has_assets(&self) -> bool {
        match self {
            Self::Raw => false,
            Self::Asset => true,
            Self::Branch(children) => children.0.iter().any(Self::has_assets),
        }
    }
}

#[derive(Default)]
struct Slots(Vec<Slot>);

impl Slots {
    fn apply(&mut self, tree: &Value, patch: bool) -> Result<()> {
        self.update(tree, patch, !patch)
    }

    fn update(&mut self, tree: &Value, patch: bool, allow_assets: bool) -> Result<()> {
        let nodes = tree.as_array().ok_or("Invalid Clay slots")?;
        if !patch {
            self.0.clear();
        } else if self.0.iter().skip(nodes.len()).any(Slot::has_assets) {
            return Err("Images require a full Clay scene".into());
        }
        self.0.truncate(nodes.len());
        for (index, node) in nodes.iter().enumerate() {
            if patch && node.is_null() && index < self.0.len() {
                continue;
            }
            if patch && node.is_array() {
                let Some(Slot::Branch(children)) = self.0.get_mut(index) else {
                    return Err("Invalid Clay patch index".into());
                };
                children.apply(node, true)?;
                continue;
            }
            let asset = node.get("asset").is_some();
            if !allow_assets && (asset || self.0.get(index).is_some_and(Slot::has_assets)) {
                return Err("Images require a full Clay scene".into());
            }
            let children = match node["kind"].as_str() {
                Some("raw-text")
                    if !asset
                        && node["attrs"]["text"].is_string()
                        && node.get("children").is_none() =>
                {
                    Slot::Raw
                }
                Some("view")
                    if asset
                        && node["asset"].is_string()
                        && node["children"].as_array().is_some_and(Vec::is_empty) =>
                {
                    Slot::Asset
                }
                Some("view" | "text" | "svg")
                    if !asset && node["attrs"].is_object() && node["style"].is_string() =>
                {
                    let mut children = Slots::default();
                    children.update(&node["children"], false, allow_assets)?;
                    Slot::Branch(children)
                }
                _ => return Err("Invalid Clay node or slot reference".into()),
            };
            if index == self.0.len() {
                self.0.push(children);
            } else {
                self.0[index] = children;
            }
        }
        Ok(())
    }
}

fn merge_slots(previous: &mut Value, next: &mut Value) -> Result<()> {
    let old = previous.as_array_mut().ok_or("Missing Clay slots")?;
    let new = next.as_array_mut().ok_or("Missing Clay patch")?;
    for (index, slot) in new.iter_mut().enumerate() {
        if slot.is_object() {
            continue;
        }
        let base = old.get_mut(index).ok_or("Invalid Clay patch index")?;
        if slot.is_null() {
            *slot = base.take();
        } else if base.is_object() {
            merge_slots(&mut base["children"], slot)?;
            base["children"] = slot.take();
            *slot = base.take();
        } else if !base.is_null() {
            merge_slots(base, slot)?;
        }
    }
    Ok(())
}

fn queue_commit(pending: &Pending, mut message: Value) -> Result<()> {
    let mut queue = pending.lock().unwrap();
    let notify = queue.is_none();
    if message["patch"] == true
        && let Some(base) = queue.as_mut()
    {
        merge_slots(&mut base["tree"], &mut message["tree"])?;
        message["patch"] = Value::Bool(base["patch"] == true);
    }
    *queue = Some(message);
    drop(queue);
    if notify {
        dispatch(Event::Commit);
    }
    Ok(())
}

fn read(stdout: ChildStdout, pending: Pending) -> Result<()> {
    let mut input = BufReader::new(stdout);
    let mut line = Vec::new();
    let mut scene_bytes = 0;
    let mut slots = Slots::default();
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
                if message["patch"] == true {
                    if scene_bytes == 0 || scene_bytes + line.len() > LIMIT {
                        return Err("Invalid Hermes patch stream".into());
                    }
                    scene_bytes += line.len();
                } else {
                    scene_bytes = line.len();
                }
                slots.apply(&message["tree"], message["patch"] == true)?;
                queue_commit(&pending, message)?;
            }
            Some("image") => {
                let id = message["id"].as_u64().ok_or("Invalid image ID")?;
                let uri = message["uri"]
                    .as_str()
                    .filter(|s| s.len() <= 8192)
                    .ok_or("Invalid image URI")?;
                let method = message
                    .get("method")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let body = message
                    .get("body")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let mut headers = Vec::new();
                if let Some(map) = message.get("headers").and_then(Value::as_object) {
                    for (name, value) in map {
                        headers.push((
                            name.clone(),
                            value.as_str().ok_or("Invalid image header")?.to_owned(),
                        ));
                    }
                }
                dispatch(Event::Image(
                    id,
                    images::Request {
                        uri: uri.to_owned(),
                        method,
                        body,
                        headers,
                    },
                ));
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


fn attach_image_animation(node: &mut Value, image: &unikit_assets::Raster, animations: &mut Animations) {
    if let Some(id) = animations.register(image) {
        node["unikitAnim"] = Value::String(id);
    }
}

fn mount_assets(
    message: &mut Value,
    root: &std::path::Path,
    images: &Images,
    animations: &mut Animations,
) -> Result<()> {
    let mut bytes = 32 * 1024 * 1024;
    let mut pixels = 16 * 1024 * 1024;
    let mut nodes: Vec<_> = message["tree"]
        .as_array_mut()
        .ok_or("Missing scene")?
        .iter_mut()
        .collect();
    while let Some(node) = nodes.pop() {
        if let Some(Value::String(uri)) = node.as_object_mut().and_then(|obj| obj.remove("asset")) {
            let image = if uri.starts_with("remote:") {
                images.get(&uri, bytes)
            } else {
                unikit_assets::raster(root, &uri, bytes)
            };
            let Some(image) = image else {
                continue;
            };
            let cost = image.byte_len();
            if cost > bytes {
                continue;
            }
            bytes -= cost;
            if image.width * image.height > pixels {
                continue;
            }
            pixels -= image.width * image.height;
            let caps = node.get("caps").and_then(Value::as_array).filter(|c| c.len() == 4).and_then(|c| {
                Some([
                    c[0].as_f64()?,
                    c[1].as_f64()?,
                    c[2].as_f64()?,
                    c[3].as_f64()?,
                ])
            });
            if let Some(caps) = caps {
                let bounds = node.get("bounds").and_then(Value::as_array).filter(|b| b.len() == 6).and_then(|b| {
                    Some([b[0].as_f64()?, b[1].as_f64()?])
                });
                let offset = node.get("capsOffset").and_then(Value::as_array).filter(|o| o.len() == 2).and_then(|o| {
                    Some([o[0].as_f64()?, o[1].as_f64()?])
                }).unwrap_or([0.0, 0.0]);
                let Some([w, h]) = bounds else { continue; };
                if !(w > 0.0 && h > 0.0 && caps.iter().all(|v| v.is_finite() && *v >= 0.0)) {
                    continue;
                }
                let source_scale = node.get("scale").and_then(Value::as_f64).unwrap_or(1.0).max(0.0);
                let iw = f64::from(image.width);
                let ih = f64::from(image.height);
                let dl = caps[1].min(w);
                let dr = caps[3].min((w - dl).max(0.0));
                let dt = caps[0].min(h);
                let db = caps[2].min((h - dt).max(0.0));
                let sl = (caps[1] * source_scale).min(iw);
                let sr = (caps[3] * source_scale).min((iw - sl).max(0.0));
                let st = (caps[0] * source_scale).min(ih);
                let sb = (caps[2] * source_scale).min((ih - st).max(0.0));
                let sx = [0.0, sl, iw - sr];
                let sw = [sl, (iw - sl - sr).max(0.0), sr];
                let sy = [0.0, st, ih - sb];
                let sh = [st, (ih - st - sb).max(0.0), sb];
                let dx = [0.0, dl, w - dr];
                let dw = [dl, (w - dl - dr).max(0.0), dr];
                let dy = [0.0, dt, h - db];
                let dh = [dt, (h - dt - db).max(0.0), db];
                let tint = node.get("tint").and_then(Value::as_u64).and_then(|v| u32::try_from(v).ok());
                let mut children = Vec::new();
                let mut total_cost = 0usize;
                let mut failed = false;
                for row in 0..3 {
                    if !(sh[row] > 0.0 && dh[row] > 0.0) { continue; }
                    for col in 0..3 {
                        if !(sw[col] > 0.0 && dw[col] > 0.0) { continue; }
                        let (x0, x1) = (sx[col].floor() as u32, ((sx[col] + sw[col]).ceil() as u32).min(image.width));
                        let (y0, y1) = (sy[row].floor() as u32, ((sy[row] + sh[row]).ceil() as u32).min(image.height));
                        let Some(slice) = image.clone().crop(x0, y0, x1, y1) else { failed = true; break; };
                        let slice = match tint {
                            Some(rgba) => match slice.tint(rgba) {
                                Some(slice) => slice,
                                None => { failed = true; break; }
                            },
                            None => slice,
                        };
                        total_cost += slice.byte_len();
                        let style = format!(
                            "position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;",
                            dx[col] - offset[0],
                            dy[row] - offset[1],
                            dw[col],
                            dh[row]
                        );
                        let mut child = json!({
                            "kind":"image","style":style,
                            "attrs":{"mode":"scaleToFill","src":format!("data:{};base64,{}", slice.mime, STANDARD.encode(&slice.bytes))},
                            "children":[]
                        });
                        attach_image_animation(&mut child, &slice, animations);
                        children.push(child);
                    }
                    if failed { break; }
                }
                let extra = total_cost.saturating_sub(cost);
                if failed || children.is_empty() || extra > bytes {
                    continue;
                }
                bytes -= extra;
                node["kind"] = json!("view");
                node["style"] = Value::String(format!("position:absolute;left:0px;top:0px;width:{}px;height:{}px;", w, h));
                node["attrs"] = json!({});
                node["children"] = Value::Array(children);
                if let Some(children) = node.get_mut("children").and_then(Value::as_array_mut) {
                    nodes.extend(children.iter_mut());
                }
                continue;
            }
            let Some((image, style, mode)) = visible_image(node, image) else {
                continue;
            };
            let image = match node.get("tint").and_then(Value::as_u64) {
                Some(rgba) => {
                    let Some(tinted) = image.tint(u32::try_from(rgba)?) else {
                        continue;
                    };
                    tinted
                }
                None => image,
            };
            let extra = image.byte_len().saturating_sub(cost);
            if extra > bytes {
                continue;
            }
            bytes -= extra;
            node["kind"] = json!("image");
            node["style"] = Value::String(style);
            node["attrs"] = json!({"mode": mode, "src": format!("data:{};base64,{}", image.mime, STANDARD.encode(&image.bytes))});
            attach_image_animation(node, &image, animations);
        }
        if let Some(children) = node.get_mut("children").and_then(Value::as_array_mut) {
            nodes.extend(children);
        }
    }
    Ok(())
}

fn copy_rows(buffer: &mut [u32], pixels: &[u32], width: usize, initialized: bool) {
    if !initialized {
        buffer.copy_from_slice(pixels);
        return;
    }
    for (dst, src) in buffer
        .chunks_exact_mut(width)
        .zip(pixels.chunks_exact(width))
    {
        if dst != src {
            dst.copy_from_slice(src);
        }
    }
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
    view: View,
    window: Rc<Window>,
    surface: Surface<Rc<Window>, Rc<Window>>,
    frame: Option<Frame>,
    size: (u32, u32, f64),
    mouse: Option<PhysicalPosition<f64>>,
    down: bool,
    modifiers: ModifiersState,
    fixed: bool,
    initial_size: LogicalSize<u32>,
    input: SyncSender<Value>,
    next_commit: Instant,
    scene: Option<Value>,
    animations: Animations,
}

impl Display {
    fn new(events: &ActiveEventLoop, title: &str, input: SyncSender<Value>) -> Result<Self> {
        let initial_size = LogicalSize::new(
            window_dimension("UNIKIT_WINDOW_WIDTH", 800),
            window_dimension("UNIKIT_WINDOW_HEIGHT", 600),
        );
        let fixed = window_fixed();
        let attrs = Window::default_attributes()
            .with_title(title)
            .with_inner_size(initial_size)
            .with_resizable(!fixed);
        let window = Rc::new(events.create_window(attrs)?);
        let context = Context::new(window.clone())?;
        let surface = Surface::new(&context, window.clone())?;
        let view = View::new(
            initial_size.width as f32,
            initial_size.height as f32,
            window.scale_factor() as f32,
        )?;
        let mut display = Self {
            view,
            window,
            surface,
            frame: None,
            size: (0, 0, 0.),
            mouse: None,
            down: false,
            modifiers: ModifiersState::empty(),
            fixed,
            initial_size,
            input,
            next_commit: Instant::now(),
            scene: Some(Value::Array(Vec::new())),
            animations: Animations::default(),
        };
        display.resize()?;
        display.view.submit(&json!({"type":"commit", "tree":[]}))?;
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
            "dark":self.window.theme()==Some(Theme::Dark), "patches":true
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
        let initialized = buffer.age() != 0;
        copy_rows(&mut buffer, &frame.pixels, frame.width, initialized);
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
                        "l" if self.modifiers.shift_key() => {
                            self.fixed = !self.fixed;
                            self.window.set_resizable(!self.fixed);
                            if self.fixed {
                                let _ = self.window.request_inner_size(self.initial_size);
                            }
                            return Ok(());
                        }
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

    fn submit(
        &mut self,
        pending: &Pending,
        assets: &std::path::Path,
        images: &Images,
    ) -> Result<()> {
        let Some(mut message) = pending.lock().unwrap().take() else {
            return Ok(());
        };
        if message["patch"] != true {
            self.animations.clear();
            mount_assets(&mut message, assets, images, &mut self.animations)?;
            self.scene = Some(message["tree"].clone());
        } else if !self.animations.states.is_empty()
            && let (Some(scene), Some(tree)) = (self.scene.as_mut(), message.get("tree"))
        {
            apply_tree_patch(scene, tree);
        }
        self.view.submit(&message)?;
        self.next_commit = Instant::now() + Duration::from_millis(16);
        Ok(())
    }

    fn advance_animations(&mut self, now: Instant) -> Result<()> {
        if !self.animations.tick(now) {
            return Ok(());
        }
        let Some(scene) = self.scene.as_mut() else {
            return Ok(());
        };
        self.animations.apply(scene);
        let message = json!({"type":"commit", "patch":false, "tree": scene.clone()});
        self.view.submit(&message)?;
        self.next_commit = now + Duration::from_millis(16);
        Ok(())
    }

    fn animation_deadline(&self) -> Option<Instant> {
        self.animations.deadline()
    }
}

struct App {
    title: String,
    assets: std::path::PathBuf,
    input: SyncSender<Value>,
    pending: Pending,
    images: Images,
    display: Option<Display>,
    tasks: BinaryHeap<Reverse<(Instant, Task)>>,
    failure: Option<String>,
}

impl App {
    fn handle(&mut self, event: Event) -> Result<()> {
        let display = self.display.as_mut().ok_or("Clay window unavailable")?;
        match event {
            Event::Commit => {}
            Event::Image(id, request) => self.images.request(&self.input, id, request)?,
            Event::ImageReady(job, image) => self.images.finish(&self.input, job, image)?,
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
            && let Err(err) = display.submit(&self.pending, &self.assets, &self.images)
        {
            return self.fail(events, err);
        }
        if let Err(err) = display.advance_animations(now) {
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
            .chain(display.animation_deadline())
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
        images: Images::default(),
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
fn validate_patches_against_the_last_scene_not_the_pending_queue() {
    let mut slots = Slots::default();
    let view = json!({"kind":"view","attrs":{},"style":"","children":[]});
    slots.apply(&json!([view]), false).unwrap();
    slots.apply(&json!([null]), true).unwrap();
    slots.apply(&json!([[view]]), true).unwrap();
    slots.apply(&json!([[null]]), true).unwrap();
    slots.apply(&json!([[]]), true).unwrap();
    assert!(slots.apply(&json!([[null]]), true).is_err());
    slots.apply(&json!([]), false).unwrap();
    assert!(slots.apply(&json!([null]), true).is_err());
    assert!(slots.apply(&json!([[]]), true).is_err());
    assert!(slots.apply(&json!([null]), false).is_err());
    assert!(slots.apply(&json!([{"kind":"image"}]), false).is_err());
}

#[test]
fn image_budget_is_only_recomputed_for_full_scenes() {
    let mut slots = Slots::default();
    let image = json!({"kind":"view","attrs":{},"style":"","children":[],"asset":"a.png"});
    let branch = json!({"kind":"view","attrs":{},"style":"","children":[image]});
    assert!(slots.apply(&json!([branch]), true).is_err());
    slots.apply(&json!([branch]), false).unwrap();
    slots.apply(&json!([null]), true).unwrap();
    assert!(slots.apply(&json!([]), true).is_err());
    assert!(slots.apply(&json!([[]]), true).is_err());
    slots.apply(&json!([]), false).unwrap();
}

#[test]
fn pending_patches_keep_prior_edits_and_truncate_children() {
    let queue = Pending::default();
    let patch = |tree: Value| queue_commit(&queue, json!({"patch":true, "tree":tree})).unwrap();
    let a = json!({"kind":"view", "style":"a", "children":[]});
    let b = json!({"kind":"view", "style":"b", "children":[]});
    let root = json!({"kind":"view", "style":"parent", "children":[a,a,a]});
    queue_commit(&queue, json!({"tree":[root,a]})).unwrap();
    patch(json!([[null, b, null], null]));
    patch(json!([[b, null], null]));
    let full = queue.lock().unwrap().take().unwrap();
    assert_eq!(full["patch"], false);
    assert_eq!(full["tree"][0]["style"], "parent");
    assert_eq!(full["tree"][0]["children"], json!([b, b]));
    assert_eq!(full["tree"][1], a);
    patch(json!([[null, b], null]));
    patch(json!([[a, null], b]));
    assert_eq!(
        queue.lock().unwrap().take().unwrap()["tree"],
        json!([[a, b], b])
    );
    patch(json!([null, b]));
    queue_commit(&queue, json!({"tree":[a]})).unwrap();
    assert_eq!(queue.lock().unwrap().take().unwrap()["tree"], json!([a]));
    assert!(merge_slots(&mut json!([]), &mut json!([null])).is_err());
}

#[test]
fn rows_match_the_latest_frame_even_with_older_buffers() {
    let pixels = [1, 2, 3, 4, 5, 6];
    for initialized in [false, true] {
        let mut buffer = [1, 0, 3, 4, 0, 6];
        copy_rows(&mut buffer, &pixels, 2, initialized);
        assert_eq!(buffer, pixels);
    }
}

#[test]
fn animations_decode_frames_loop_and_stop() {
    let gif = STANDARD
        .decode("R0lGODlhAgACAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAAAAAACwAAAAAAgACAAACAoRRACH5BAAAAAAALAAAAAACAAIAgAAA/wAAAAIChFEAOw==")
        .unwrap();
    let raster = unikit_assets::raster_bytes(gif)
        .filter(unikit_assets::Raster::decodes)
        .unwrap();
    let mut animations = Animations::default();
    let id = animations.register(&raster).unwrap();
    let state = animations.states.get_mut(&id).unwrap();
    assert_eq!(state.frames.len(), 2);
    assert_eq!(state.durations.len(), 2);
    let base = Instant::now();
    state.durations = vec![10, 10];
    state.deadline = base;
    state.loops = Some(2);
    assert!(animations.tick(base));
    assert_eq!(animations.states[&id].index, 1);
    assert_eq!(animations.states[&id].plays, 0);
    assert!(animations.tick(base + Duration::from_millis(10)));
    assert_eq!(animations.states[&id].index, 0);
    assert_eq!(animations.states[&id].plays, 1);
    assert!(animations.tick(base + Duration::from_millis(20)));
    assert_eq!(animations.states[&id].index, 1);
    assert!(!animations.tick(base + Duration::from_millis(30)));
    assert!(animations.states[&id].finished);
    assert!(animations.deadline().is_none());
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
    let storage = std::path::Path::new(&args[2]);
    prepare_storage(storage)?;
    let events = EventLoop::with_user_event().build()?;
    PROXY
        .set(events.create_proxy())
        .map_err(|_| "Already running")?;
    let executable =
        env::current_exe()?.with_file_name(format!("unikit-hermes{}", env::consts::EXE_SUFFIX));
    let mut command = Command::new(executable);
    command
        .args(&args)
        .env(
            "UNIKIT_ENGINE_APP_DATA",
            storage.parent().ok_or("Invalid storage path")?,
        )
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
