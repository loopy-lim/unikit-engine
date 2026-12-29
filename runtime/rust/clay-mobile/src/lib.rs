#![cfg(any(target_os = "android", target_os = "ios"))]

#[cfg(feature = "standalone")]
#[path = "../../clay/src/images.rs"]
mod images;
#[cfg(feature = "standalone")]
#[path = "../../mobile/src/network.rs"]
mod network;
#[path = "../../clay/src/sdk.rs"]
mod sdk;
#[cfg(feature = "standalone")]
#[path = "../../mobile/src/storage.rs"]
mod storage;

use serde_json::{Value, json};
use std::cmp::Reverse;
use std::collections::BinaryHeap;
#[cfg(feature = "standalone")]
use std::collections::HashSet;
use std::path::Path;
#[cfg(feature = "standalone")]
use std::path::PathBuf;
use std::sync::{Mutex, mpsc};
use std::time::Instant;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const LIMIT: usize = 8 * 1024 * 1024;

enum Event {
    Task(Instant, sdk::Task),
    Failure(String),
    Output(Value),
    #[cfg(feature = "standalone")]
    Keyboard(bool),
    Frame,
}

static TX: Mutex<Option<mpsc::Sender<Event>>> = Mutex::new(None);

fn dispatch(event: Event) {
    if let Ok(slot) = TX.lock()
        && let Some(tx) = slot.as_ref()
    {
        let _ = tx.send(event);
    }
}

struct Surface;

impl Surface {
    fn acquire() -> Result<(Self, mpsc::Receiver<Event>)> {
        let mut slot = TX.lock().map_err(|_| "Clay channel unavailable")?;
        if slot.is_some() {
            return Err("Only one active Clay surface per process".into());
        }
        let (tx, events) = mpsc::channel();
        *slot = Some(tx);
        Ok((Self, events))
    }
}

impl Drop for Surface {
    fn drop(&mut self) {
        if let Ok(mut slot) = TX.lock() {
            slot.take();
            sdk::take_frame();
        }
    }
}

pub struct Mobile {
    view: sdk::View,
    _surface: Surface,
    events: mpsc::Receiver<Event>,
    tasks: BinaryHeap<Reverse<(Instant, sdk::Task)>>,
    pixels: Vec<u32>,
    size: [usize; 2],
    revision: u64,
    #[cfg(feature = "standalone")]
    pointer: bool,
    #[cfg(feature = "standalone")]
    focused: Option<i64>,
    #[cfg(feature = "standalone")]
    secure: HashSet<i64>,
    #[cfg(feature = "standalone")]
    images: images::Assets,
    #[cfg(feature = "standalone")]
    assets: Option<PathBuf>,
    #[cfg(feature = "standalone")]
    storage: PathBuf,
    #[cfg(feature = "standalone")]
    network: Option<unikit_network::ClientSession>,
}

impl Mobile {
    pub fn open(
        width: u32,
        height: u32,
        #[cfg(feature = "standalone")] assets: Option<PathBuf>,
        #[cfg(feature = "standalone")] storage: PathBuf,
        library: &Path,
        icu: &str,
    ) -> Result<Self> {
        let (surface, events) = Surface::acquire()?;
        let view = sdk::View::open(width as f32, height as f32, 1., library, icu)?;
        Ok(Self {
            view,
            _surface: surface,
            events,
            tasks: BinaryHeap::new(),
            pixels: Vec::new(),
            size: [width as usize, height as usize],
            revision: 0,
            #[cfg(feature = "standalone")]
            pointer: false,
            #[cfg(feature = "standalone")]
            focused: None,
            #[cfg(feature = "standalone")]
            secure: HashSet::new(),
            #[cfg(feature = "standalone")]
            images: images::Assets::mobile(assets.clone()),
            #[cfg(feature = "standalone")]
            assets,
            #[cfg(feature = "standalone")]
            storage,
            #[cfg(feature = "standalone")]
            network: None,
        })
    }

    pub fn resize(&mut self, width: u32, height: u32) {
        self.size = [width as usize, height as usize];
        self.pixels.clear();
        self.view.resize(width as f32, height as f32, 1.);
    }

    pub fn pixels(&self) -> &[u32] {
        &self.pixels
    }

    fn pump(&mut self) -> Result<String> {
        let mut events = Vec::new();
        let mut paint = false;
        #[cfg(feature = "standalone")]
        let previous_focus = {
            self.view.animate(Instant::now())?;
            self.focused
        };
        for _ in 0..512 {
            if let Some(&Reverse((when, task))) = self.tasks.peek()
                && when <= Instant::now()
            {
                self.tasks.pop();
                self.view.run(task);
                continue;
            }
            let Ok(event) = self.events.try_recv() else {
                break;
            };
            match event {
                Event::Task(when, task) => self.tasks.push(Reverse((when, task))),
                Event::Failure(reason) => return Err(reason.into()),
                Event::Frame => {
                    if let Some(frame) = sdk::take_frame()
                        && [frame.width, frame.height] == self.size
                    {
                        self.pixels = frame.pixels;
                        for pixel in &mut self.pixels {
                            *pixel |= 0xff000000;
                        }
                        paint = true;
                    }
                }
                #[cfg(not(feature = "standalone"))]
                Event::Output(message) => {
                    if message["type"] != "layout" || message["revision"] != self.revision {
                        return Err("Unexpected Fabric renderer response".into());
                    }
                    events.push(message);
                }
                #[cfg(feature = "standalone")]
                Event::Output(mut message) => {
                    if message["type"] == "layout" && message["svg"] == true {
                        self.view.schedule_svg();
                    }
                    if message["type"] == "input" {
                        let tag = message["tag"].as_i64().ok_or("Missing input tag")?;
                        match message["name"].as_str() {
                            Some("topFocus") => self.focused = Some(tag),
                            Some("topBlur") if self.focused == Some(tag) => self.focused = None,
                            _ => (),
                        }
                        message = json!({"type":"input","inputs":[message]});
                    }
                    events.push(message);
                }
                #[cfg(feature = "standalone")]
                Event::Keyboard(show) => {
                    if !show {
                        self.focused = None;
                    }
                }
            }
        }
        #[cfg(feature = "standalone")]
        let paint_or_focus = paint || previous_focus != self.focused;
        #[cfg(not(feature = "standalone"))]
        let paint_or_focus = paint;
        if !paint_or_focus && events.is_empty() {
            return Ok(String::new());
        }
        #[cfg(feature = "standalone")]
        let batch = json!({"type":"clay","events":events,"paint":paint,"keyboard":self.focused.unwrap_or(0),"secure":self.focused.is_some_and(|tag| self.secure.contains(&tag))});
        #[cfg(not(feature = "standalone"))]
        let batch = json!({"events":events,"paint":paint});
        Ok(batch.to_string())
    }

    pub fn handle(&mut self, message: &str) -> std::result::Result<String, String> {
        self.apply(message).map_err(|e| e.to_string())
    }

    fn apply(&mut self, message: &str) -> Result<String> {
        if message.len() > LIMIT {
            return Err("Mobile message exceeds 8 MiB".into());
        }
        let m: Value = serde_json::from_str(message)?;
        match m["type"].as_str() {
            Some("tick") => self.pump(),
            Some("commit") => {
                if m["revision"].as_u64() != Some(self.revision + 1) {
                    return Err("Bad Clay revision".into());
                }
                self.commit(m)?;
                self.revision += 1;
                Ok(String::new())
            }
            #[cfg(feature = "standalone")]
            _ => self.command(m),
            #[cfg(not(feature = "standalone"))]
            _ => Err("Fabric renderer accepts only commit and tick".into()),
        }
    }

    #[cfg(not(feature = "standalone"))]
    fn commit(&mut self, scene: Value) -> Result<()> {
        let mut nodes: Vec<_> = scene["tree"]
            .as_array()
            .ok_or("Expected Fabric tree")?
            .iter()
            .collect();
        while let Some(node) = nodes.pop() {
            if !matches!(node["kind"].as_str(), Some("view" | "text" | "raw-text")) {
                return Err("Unsupported Fabric drawing primitive".into());
            }
            nodes.extend(node["children"].as_array().ok_or("Missing children")?);
        }
        self.view.submit(&scene)
    }
}

#[cfg(feature = "standalone")]
impl Mobile {
    fn commit(&mut self, mut m: Value) -> Result<()> {
        self.images.prepare(&mut m)?;
        self.secure.clear();
        let mut stack: Vec<_> = m["tree"]
            .as_array()
            .ok_or("Expected tree")?
            .iter()
            .collect();
        while let Some(node) = stack.pop() {
            if node["attrs"]["type"] == "password" {
                self.secure
                    .insert(node["tag"].as_i64().ok_or("Missing tag")?);
            }
            stack.extend(node["children"].as_array().ok_or("Missing children")?);
        }
        self.view.update(&m)
    }

    fn command(&mut self, mut m: Value) -> Result<String> {
        match m["type"].as_str() {
            Some("animated") => self.view.update(&m)?,
            Some("network") => return Ok(self.network_message(&m)),
            Some("storage") => return Ok(storage::reply(Some(&self.storage), &m)),
            Some("imageSize") => {
                if let (Some(uri), Some(data)) = (m["uri"].as_str(), m["data"].as_str()) {
                    self.images.store(uri, data);
                }
                let (width, height) = self.images.size(&m["uri"]);
                return Ok(
                    json!({"type":"imageSize","id":m["id"],"width":width,"height":height})
                        .to_string(),
                );
            }
            Some("forgetImage") => self
                .images
                .forget(m["uri"].as_str().ok_or("Missing image URI")?),
            _ if self.revision == 0 => (),
            Some("scrollTo" | "inputCommand" | "deleteSurrounding") => self.view.update(&m)?,
            Some("click" | "wheel") => {
                let click = m["type"] == "click";
                let point = if click {
                    [
                        m["x"].as_f64().ok_or("Missing x")?,
                        m["y"].as_f64().ok_or("Missing y")?,
                    ]
                } else {
                    serde_json::from_value(m["point"].take())?
                };
                self.view
                    .pointer(if self.pointer { 6 } else { 4 }, point, false, [0.; 2]);
                self.pointer = true;
                if click {
                    self.view.pointer(2, point, true, [0.; 2]);
                    self.view.pointer(1, point, false, [0.; 2]);
                } else {
                    self.view
                        .pointer(6, point, false, serde_json::from_value(m["delta"].take())?);
                }
            }
            Some("editor") => {
                if self.focused.is_some() && m["tag"].as_i64() == self.focused {
                    let value = m["value"].as_str().ok_or("Missing editor value")?;
                    match m["op"].as_str() {
                        Some("key") if value == "Enter" => {
                            self.view.update(&json!({"type":"shortcut","op":"enter"}))?
                        }
                        Some("key") => self.view.key(value, "")?,
                        Some("commit") => self
                            .view
                            .update(&json!({"type":"ime","tag":self.focused,"commit":value}))?,
                        Some("compose") => self
                            .view
                            .update(&json!({"type":"ime","tag":self.focused,"preedit":value}))?,
                        _ => return Err("Invalid editor command".into()),
                    }
                }
            }
            _ => return Err("Unknown Clay mobile event".into()),
        }
        Ok(String::new())
    }
}
