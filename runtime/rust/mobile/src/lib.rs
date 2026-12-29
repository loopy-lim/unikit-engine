mod editing;
mod network;
mod storage;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::time::Instant;
use unikit_renderer::Renderer;

pub struct Mobile {
    renderer: Renderer,
    size: [u32; 2],
    assets: Option<PathBuf>,
    storage: Option<PathBuf>,
    network: Option<unikit_network::ClientSession>,
    revision: u64,
    pixels: Vec<u32>,
}

impl Mobile {
    pub fn new(width: u32, height: u32, assets: Option<PathBuf>) -> Self {
        Self {
            renderer: Renderer::default(),
            size: [width, height],
            assets,
            storage: None,
            network: None,
            revision: 0,
            pixels: Vec::new(),
        }
    }

    pub fn with_storage(mut self, root: PathBuf) -> Self {
        self.storage = Some(root);
        self
    }

    pub fn resize(&mut self, width: u32, height: u32) {
        if self.size != [width, height] {
            self.size = [width, height];
            self.pixels.clear();
        }
    }

    pub fn pixels(&self) -> &[u32] {
        &self.pixels
    }

    fn publish(&mut self) {
        let frame = self.renderer.frame();
        if self.pixels.len() != frame.pixels.len() {
            self.pixels = frame.pixels.iter().map(|p| p | 0xff000000).collect();
        } else if let Some(rect) = frame.damage {
            for y in rect.y as usize..(rect.y + rect.height) as usize {
                let start = y * self.size[0] as usize + rect.x as usize;
                let end = start + rect.width as usize;
                for (dst, src) in self.pixels[start..end]
                    .iter_mut()
                    .zip(&frame.pixels[start..end])
                {
                    *dst = src | 0xff000000;
                }
            }
        }
    }

    pub fn handle(&mut self, message: &str) -> Result<String, String> {
        self.handle_at(message, Instant::now())
    }

    fn handle_at(&mut self, message: &str, now: Instant) -> Result<String, String> {
        if message.len() > 8 * 1024 * 1024 {
            return Err("Mobile message exceeds 8 MiB".into());
        }
        let m: Value = serde_json::from_str(message).map_err(|e| e.to_string())?;
        let rev = m["revision"].as_u64();
        let changed = match m["type"].as_str() {
            Some("network") => return Ok(self.network_message(&m)),
            Some("storage") => return Ok(storage::reply(self.storage.as_deref(), &m)),
            Some("commit") => {
                let revision = rev
                    .filter(|v| *v > self.revision)
                    .ok_or("Out-of-order mobile frame")?;
                self.renderer.commit(
                    &m["tree"],
                    self.size[0],
                    self.size[1],
                    self.assets.as_deref(),
                )?;
                self.revision = revision;
                self.publish();
                let f = self.renderer.frame();
                let boxes: Vec<_> = f
                    .boxes
                    .iter()
                    .map(|b| json!([b.tag, b.x, b.y, b.width, b.height]))
                    .collect();
                let mut layout = json!({"type":"layout","revision":revision,"boxes":boxes,"images":f.images,"scrolls":f.scrolls,"animating":self.renderer.animating()});
                let events = self.renderer.take_input_events();
                self.input_state(&mut layout, events);
                return Ok(layout.to_string());
            }
            Some("forgetImage") => {
                if let Some(uri) = m["uri"].as_str() {
                    self.renderer.images.forget_remote(uri);
                }
                return Ok(String::new());
            }
            Some("imageSize") => {
                let id = m["id"].as_u64().ok_or("Missing image request id")?;
                let uri = m["uri"].as_str().ok_or("Missing image URI")?;
                let (width, height) = if let Some(data) = m["data"].as_str() {
                    STANDARD
                        .decode(data)
                        .ok()
                        .and_then(|bytes| self.renderer.images.store_remote(uri, bytes))
                } else {
                    self.assets
                        .as_deref()
                        .and_then(|root| self.renderer.images.asset_size(root, uri))
                }
                .unwrap_or_default();
                return Ok(
                    json!({"type":"imageSize","id":id,"width":width,"height":height}).to_string(),
                );
            }
            _ if self.pixels.is_empty() || rev.is_some_and(|n| n != self.revision) => {
                return Ok(String::new());
            }
            Some("click" | "inputCommand" | "editor") => return self.edit(&m),
            Some("wheel") => {
                let [x, y] = pair(&m["point"])?;
                self.renderer.wheel(x, y, pair(&m["delta"])?)?
            }
            Some("scrollTo") => {
                let tag = m["tag"]
                    .as_i64()
                    .and_then(|n| i32::try_from(n).ok())
                    .ok_or("Invalid scroll tag")?;
                let offset = (!m["offset"].is_null())
                    .then(|| pair(&m["offset"]))
                    .transpose()?;
                if m["animated"] == true {
                    self.renderer.animate_scroll(tag, offset, now);
                    false
                } else {
                    self.renderer.scroll_to(tag, offset)?
                }
            }
            Some("advance") => self.renderer.advance(now)?,
            _ => return Err("Unknown mobile event".into()),
        };
        let animating = self.renderer.animating();
        if !changed {
            return Ok(if animating {
                json!({"type":"animation","revision":self.revision,"animating":true}).to_string()
            } else {
                String::new()
            });
        }
        self.publish();
        Ok(json!({"type":"scroll","revision":self.revision,"scrolls":self.renderer.frame().scrolls,"animating":animating}).to_string())
    }
}

fn pair(input: &Value) -> Result<[f32; 2], String> {
    serde_json::from_value(input.clone()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn animated_scroll_survives_commits_and_stops_on_drag_or_completion() {
        use std::time::Duration;
        let mut host = Mobile::new(40, 20, None);
        let start = Instant::now();
        let mut send = |message: Value, ms| {
            let reply = host
                .handle_at(&message.to_string(), start + Duration::from_millis(ms))
                .unwrap();
            if reply.is_empty() {
                Value::Null
            } else {
                serde_json::from_str(&reply).unwrap()
            }
        };
        let commit = |revision| {
            json!({"type":"commit","revision":revision,"tree":[
                {"tag":2,"name":"RCTScrollView","props":{"height":20},"children":[
                    {"tag":4,"name":"RCTView","props":{"height":100},"children":[]}
                ]}
            ]})
        };
        let end = json!({"type":"scrollTo","tag":2,"offset":null,"animated":true});
        let tick = json!({"type":"advance"});
        send(commit(1), 0);
        assert_eq!(send(end.clone(), 0)["type"], "animation");
        assert_eq!(send(tick.clone(), 120)["scrolls"][0][1][1], 70.0);
        assert_eq!(send(commit(2), 121)["animating"], true);
        let drag = send(json!({"type":"wheel","point":[1,1],"delta":[0,-20]}), 125);
        assert_eq!(drag["animating"], false);
        assert_eq!(drag["scrolls"][0][1][1], 50.0);
        assert!(send(tick.clone(), 250).is_null());
        send(end, 255);
        let last = send(tick.clone(), 495);
        assert_eq!(last["animating"], false);
        assert_eq!(last["scrolls"][0][1][1], 80.0);
        assert!(send(tick, 500).is_null());
    }

    #[test]
    fn mobile_coordinates_follow_scroll_and_resize() {
        let mut host = Mobile::new(40, 20, None);
        let mut msg = json!({"type":"commit","revision":1,"tree":[
          {"tag":2,"name":"RCTScrollView","props":{"height":20},"children":[
            {"tag":4,"name":"RCTView","props":{"height":20,"backgroundColor":-65536,"onClick":true},"children":[]},
            {"tag":6,"name":"RCTView","props":{"height":20,"backgroundColor":-16776961,"onClick":true},"children":[]}
          ]}
        ]});
        host.handle(&msg.to_string()).unwrap();
        assert_eq!(host.pixels()[0], 0xffff0000);
        assert!(host.handle(&msg.to_string()).is_err());
        let tap = r#"{"type":"click","x":5,"y":5}"#;
        let tag = |m: &mut Mobile| {
            serde_json::from_str::<Value>(&m.handle(tap).unwrap()).unwrap()["tag"].as_i64()
        };
        assert_eq!(tag(&mut host), Some(4));
        host.handle(r#"{"type":"wheel","point":[5,5],"delta":[0,20]}"#)
            .unwrap();
        assert_eq!(host.pixels()[0], 0xff0000ff);
        assert_eq!(tag(&mut host), Some(6));
        host.resize(20, 40);
        assert!(host.handle(tap).unwrap().is_empty());
        msg["revision"] = json!(2);
        host.handle(&msg.to_string()).unwrap();
        assert_eq!(tag(&mut host), Some(6));
    }
}
