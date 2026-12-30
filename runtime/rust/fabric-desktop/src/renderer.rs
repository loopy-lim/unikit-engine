use super::{Coverage, SURFACES, Value, c_void, sdk};
#[cfg(test)]
#[path = "frames.rs"]
mod frames;
use std::cell::RefCell;
use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, mpsc};
use std::time::Instant;

pub(super) type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
pub(super) const LIMIT: usize = 8 * 1024 * 1024;

pub(super) enum Event {
    Task(Instant, sdk::Task),
    Frame,
    Output(Value),
    Failure(String),
}

static EVENTS: Mutex<Option<mpsc::Sender<Event>>> = Mutex::new(None);
thread_local! {
    static ACTIVE: RefCell<Option<Renderer>> = const { RefCell::new(None) };
}

pub(super) fn dispatch(event: Event) {
    if let Ok(events) = EVENTS.lock()
        && let Some(tx) = events.as_ref()
    {
        let _ = tx.send(event);
    }
}

pub(super) fn next_ticket() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

struct Session;

impl Drop for Session {
    fn drop(&mut self) {
        sdk::take_frame();
        if let Ok(mut events) = EVENTS.lock() {
            *events = None;
        }
    }
}

struct Renderer {
    key: (usize, i32),
    ticket: u64,
    single_frame: bool,
    pass: Option<RenderPass>,
    layer: bool,
    native: Vec<Coverage>,
}

struct RenderPass {
    viewport: [f32; 3],
    tasks: BinaryHeap<Reverse<(Instant, sdk::Task)>>,
    events: mpsc::Receiver<Event>,
    view: sdk::View,
    _session: Session,
}

impl Renderer {
    fn attached(&self, require_clean: bool) -> bool {
        SURFACES.lock().is_ok_and(|surfaces| {
            surfaces
                .get(&self.key)
                .is_some_and(|s| s.ticket == self.ticket && (!require_clean || !s.dirty))
        })
    }

    fn tick(&mut self, layer: bool) -> Result<Option<sdk::Frame>> {
        let switching = layer != self.layer;
        if switching {
            self.pass.take();
            self.layer = layer;
        }
        let one_shot = self.single_frame || layer;
        let (viewport, scene) = {
            let mut surfaces = SURFACES.lock().map_err(|_| "Unavailable surfaces")?;
            let surface = surfaces
                .get_mut(&self.key)
                .filter(|s| s.ticket == self.ticket)
                .ok_or("Detached surface")?;
            let ready = !one_shot || self.pass.is_none();
            let scene = if ready && (switching || surface.dirty) && surface.viewport.is_some() {
                surface.dirty = false;
                self.native.clear();
                Some(
                    surface
                        .scene(self.key.1, &mut self.native)
                        .ok_or("Invalid Fabric tree")?,
                )
            } else {
                None
            };
            (surface.viewport, scene)
        };
        if let (Some(scene), Some(size)) = (scene, viewport) {
            if serde_json::to_vec(&scene)?.len() > LIMIT {
                return Err("Fabric snapshot exceeds 8 MiB".into());
            }
            let pass = match self.pass.as_mut() {
                Some(pass) => pass,
                None => self.pass.insert(RenderPass::new(size)?),
            };
            if pass.viewport != size {
                let [width, height, scale] = size;
                pass.view.resize(width, height, scale);
                pass.viewport = size;
            }
            pass.view.submit(&scene)?;
        }
        let Some(pass) = self.pass.as_mut() else {
            return Ok(None);
        };
        let frame = pass.tick()?;
        let current = viewport == Some(pass.viewport);
        if one_shot && frame.is_some() {
            self.pass.take();
        }
        if !current || !self.attached(layer) {
            return Ok(None);
        }
        if !layer {
            return Ok(frame);
        }
        let Some(frame) = frame else {
            return Ok(None);
        };
        let [w, h, scale] = viewport.ok_or("Missing desktop viewport")?;
        if frame.width != (w * scale).ceil() as usize || frame.height != (h * scale).ceil() as usize
        {
            return Ok(None);
        }
        Ok(Some(masked(frame, &self.native, scale)))
    }
}

fn masked(frame: sdk::Frame, native: &[Coverage], scale: f32) -> sdk::Frame {
    let sdk::Frame {
        width,
        height,
        mut pixels,
    } = frame;
    for area in native {
        let (rect, hidden) = match area {
            Coverage::Native(rect) => (rect, true),
            Coverage::Opaque(rect) => (rect, false),
        };
        let x = ((rect.left * scale).floor() as usize).min(width);
        let y = ((rect.top * scale).floor() as usize).min(height);
        let end = ((rect.right * scale).ceil() as usize).min(width);
        let bottom = ((rect.bottom * scale).ceil() as usize).min(height);
        for row in pixels[y * width..bottom * width].chunks_exact_mut(width) {
            for pixel in &mut row[x..end] {
                *pixel = (*pixel & 0xffffff) | if hidden { 0xff000000 } else { 0 };
            }
        }
    }
    for pixel in &mut pixels {
        *pixel = if *pixel > 0xffffff {
            0
        } else {
            *pixel | 0xff000000
        };
    }
    sdk::Frame {
        width,
        height,
        pixels,
    }
}

impl RenderPass {
    fn new(viewport: [f32; 3]) -> Result<Self> {
        let (tx, events) = mpsc::channel();
        {
            let mut current = EVENTS.lock().map_err(|_| "Unavailable Clay event queue")?;
            if current.is_some() {
                return Err("Clay renderer already in use".into());
            }
            *current = Some(tx);
        }
        let session = Session;
        let [width, height, scale] = viewport;
        Ok(Self {
            viewport,
            tasks: BinaryHeap::new(),
            events,
            view: sdk::View::new(width, height, scale)?,
            _session: session,
        })
    }

    fn tick(&mut self) -> Result<Option<sdk::Frame>> {
        for _ in 0..256 {
            match self.events.try_recv() {
                Ok(Event::Task(due, task)) => self.tasks.push(Reverse((due, task))),
                Ok(Event::Failure(message)) => return Err(message.into()),
                Ok(Event::Output(value)) => {
                    drop(value);
                    return Err("Unexpected Clay output".into());
                }
                Ok(Event::Frame) => (),
                Err(_) => break,
            }
        }
        for _ in 0..64 {
            let Some(&Reverse((due, task))) = self.tasks.peek() else {
                break;
            };
            if due > Instant::now() {
                break;
            }
            self.tasks.pop();
            self.view.run(task);
        }
        Ok(sdk::take_frame())
    }
}

pub(super) fn retire_detached() {
    let _ = ACTIVE.try_with(|slot| {
        if let Ok(mut active) = slot.try_borrow_mut()
            && active.as_ref().is_some_and(|r| !r.attached(false))
        {
            active.take();
        }
    });
}

#[unsafe(no_mangle)]
extern "C" fn unikit_desktop_viewport(
    owner: *const c_void,
    root: i32,
    width: f32,
    height: f32,
    scale: f32,
) {
    if let Ok(mut surfaces) = SURFACES.lock()
        && let Some(surface) = surfaces.get_mut(&(owner as usize, root))
    {
        let valid = [width, height, scale]
            .iter()
            .all(|x| x.is_finite() && *x > 0.)
            && (width * scale).ceil() <= 16384.
            && (height * scale).ceil() <= 16384.
            && (width * scale).ceil() * (height * scale).ceil() <= 16777216.;
        surface.viewport = valid.then_some([width, height, scale]);
        surface.dirty = true;
    }
}

#[unsafe(no_mangle)]
extern "C" fn unikit_desktop_begin(owner: *const c_void, root: i32) -> u64 {
    begin(owner, root, false)
}

#[cfg(target_os = "macos")]
#[unsafe(no_mangle)]
extern "C" fn unikit_desktop_begin_headless(owner: *const c_void, root: i32) -> u64 {
    begin(owner, root, true)
}

fn begin(owner: *const c_void, root: i32, single_frame: bool) -> u64 {
    let key = (owner as usize, root);
    retire_detached();
    ACTIVE
        .with(|slot| {
            let mut active = slot.try_borrow_mut().ok()?;
            if active.is_some() {
                return None;
            }
            let (ticket, viewport) = {
                let mut surfaces = SURFACES.lock().ok()?;
                let surface = surfaces.get_mut(&key)?;
                surface.dirty = true;
                (surface.ticket, surface.viewport?)
            };
            let pass = if single_frame {
                None
            } else {
                Some(
                    RenderPass::new(viewport)
                        .map_err(|err| eprintln!("UniKit desktop Clay: {err}"))
                        .ok()?,
                )
            };
            *active = Some(Renderer {
                key,
                ticket,
                single_frame,
                pass,
                layer: false,
                native: Vec::new(),
            });
            Some(ticket)
        })
        .unwrap_or(0)
}

#[unsafe(no_mangle)]
extern "C" fn unikit_desktop_end(ticket: u64) {
    ACTIVE.with(|slot| {
        if let Ok(mut active) = slot.try_borrow_mut()
            && active.as_ref().is_some_and(|r| r.ticket == ticket)
        {
            active.take();
        }
    });
}

#[unsafe(no_mangle)]
extern "C" fn unikit_desktop_tick(
    ticket: u64,
    receive: extern "C" fn(i32, *const u32, usize, usize),
) -> bool {
    tick(ticket, receive, false)
}

#[unsafe(no_mangle)]
extern "C" fn unikit_desktop_tick_layer(
    ticket: u64,
    receive: extern "C" fn(i32, *const u32, usize, usize),
) -> bool {
    tick(ticket, receive, true)
}

fn tick(ticket: u64, receive: extern "C" fn(i32, *const u32, usize, usize), layer: bool) -> bool {
    let result = ACTIVE.with(|slot| {
        let mut active = slot.try_borrow_mut().ok()?;
        let renderer = active.as_mut().filter(|r| r.ticket == ticket)?;
        if renderer.attached(false) {
            match renderer.tick(layer) {
                Ok(frame) => return Some((renderer.key.1, frame)),
                Err(err) => eprintln!("UniKit desktop Clay: {err}"),
            }
        }
        active.take();
        None
    });
    let Some((root, frame)) = result else {
        return false;
    };
    if let Some(frame) = frame {
        receive(root, frame.pixels.as_ptr(), frame.width, frame.height);
    }
    true
}
