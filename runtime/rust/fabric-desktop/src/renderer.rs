use super::{SURFACES, Value, c_void, sdk};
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
    viewport: [f32; 3],
    tasks: BinaryHeap<Reverse<(Instant, sdk::Task)>>,
    events: mpsc::Receiver<Event>,
    view: sdk::View,
    _session: Session,
}

impl Renderer {
    fn attached(&self) -> bool {
        SURFACES.lock().is_ok_and(|surfaces| {
            surfaces
                .get(&self.key)
                .is_some_and(|s| s.ticket == self.ticket)
        })
    }

    fn tick(&mut self) -> Result<Option<sdk::Frame>> {
        let (viewport, scene) = {
            let mut surfaces = SURFACES.lock().map_err(|_| "Unavailable surfaces")?;
            let surface = surfaces
                .get_mut(&self.key)
                .filter(|s| s.ticket == self.ticket)
                .ok_or("Detached surface")?;
            let scene = if surface.dirty && surface.viewport.is_some() {
                surface.dirty = false;
                Some(surface.scene(self.key.1).ok_or("Invalid Fabric tree")?)
            } else {
                None
            };
            (surface.viewport, scene)
        };
        if let Some([width, height, scale]) = viewport
            && viewport != Some(self.viewport)
        {
            self.view.resize(width, height, scale);
            self.viewport = [width, height, scale];
        }
        if let Some(scene) = scene {
            if serde_json::to_vec(&scene)?.len() > LIMIT {
                return Err("Fabric snapshot exceeds 8 MiB".into());
            }
            self.view.submit(&scene)?;
        }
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
        Ok(sdk::take_frame().filter(|_| viewport.is_some() && self.attached()))
    }
}

pub(super) fn retire_detached() {
    let _ = ACTIVE.try_with(|slot| {
        if let Ok(mut active) = slot.try_borrow_mut()
            && active.as_ref().is_some_and(|r| !r.attached())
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
            let (tx, events) = mpsc::channel();
            {
                let mut current = EVENTS.lock().ok()?;
                if current.is_some() {
                    return None;
                }
                *current = Some(tx);
            }
            let session = Session;
            let [w, h, scale] = viewport;
            let view = sdk::View::new(w, h, scale)
                .map_err(|err| eprintln!("UniKit desktop Clay: {err}"))
                .ok()?;
            *active = Some(Renderer {
                key,
                ticket,
                viewport,
                tasks: BinaryHeap::new(),
                events,
                view,
                _session: session,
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
    let result = ACTIVE.with(|slot| {
        let mut active = slot.try_borrow_mut().ok()?;
        let renderer = active.as_mut().filter(|r| r.ticket == ticket)?;
        if renderer.attached() {
            match renderer.tick() {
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
