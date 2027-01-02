use super::{Event, Result, dispatch};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::sync::mpsc::SyncSender;
use std::time::Instant;
use unikit_assets::Raster;
use unikit_engine_network::{ClientSession, ImageRequest as NetworkImageRequest, ImageTask};

const CAPACITY: usize = 64;
const MAX_BYTES: usize = 32 * 1024 * 1024;
const CONCURRENT: usize = 8;

enum State {
    Queued,
    Loading { job: u64, _task: Option<ImageTask> },
    Ready(Raster, Instant),
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Request {
    pub uri: String,
    pub method: String,
    pub body: String,
    pub headers: Vec<(String, String)>,
}

struct Entry {
    request: Request,
    users: Vec<u64>,
    state: State,
}

impl Entry {
    fn cost(&self) -> usize {
        match &self.state {
            State::Ready(image, _) => image.byte_len(),
            _ => 0,
        }
    }
}

#[derive(Default)]
pub(super) struct Images {
    client: Option<ClientSession>,
    entries: VecDeque<Entry>,
}

fn reply(input: &SyncSender<Value>, id: u64, image: Option<&Raster>) -> Result<()> {
    let (width, height) = image.map_or((0, 0), |image| (image.width, image.height));
    input.try_send(json!({"type":"image", "id":id, "width":width, "height":height}))?;
    Ok(())
}

impl Images {
    pub fn get(&self, key: &str, budget: usize) -> Option<Raster> {
        let id = key.strip_prefix("remote:")?.parse::<u64>().ok()?;
        let entry = self.entries.iter().find(|e| e.users.contains(&id))?;
        match &entry.state {
            State::Ready(image, _) if image.byte_len() <= budget => Some(image.clone()),
            _ => None,
        }
    }

    fn reserve(&mut self, cost: usize) -> bool {
        let mut bytes = self.entries.iter().map(Entry::cost).sum::<usize>() + cost;
        while self.entries.len() >= CAPACITY || bytes > MAX_BYTES {
            let Some(index) = self
                .entries
                .iter()
                .position(|e| e.users.is_empty() && matches!(e.state, State::Ready(..)))
            else {
                return false;
            };
            bytes -= self.entries.remove(index).unwrap().cost();
        }
        true
    }

    fn start(&mut self) {
        let active = self
            .entries
            .iter()
            .filter(|e| matches!(e.state, State::Loading { .. }))
            .count();
        for entry in self
            .entries
            .iter_mut()
            .filter(|e| matches!(e.state, State::Queued))
            .take(CONCURRENT - active)
        {
            let job = entry.users[0];
            let task = self
                .client
                .as_mut()
                .unwrap()
                .fetch_image_request(
                    NetworkImageRequest {
                        uri: &entry.request.uri,
                        method: &entry.request.method,
                        body: &entry.request.body,
                        headers: entry
                            .request
                            .headers
                            .iter()
                            .map(|(name, value)| (name.as_str(), value.as_str()))
                            .collect(),
                    },
                    move |response| {
                        let image = response.and_then(|(bytes, lifetime)| {
                            let expires = Instant::now() + lifetime;
                            unikit_assets::raster_bytes(bytes)
                                .filter(Raster::decodes)
                                .map(|image| (image, expires))
                        });
                        dispatch(Event::ImageReady(job, image));
                    },
                );
            entry.state = State::Loading { job, _task: task };
        }
    }

    pub fn request(&mut self, input: &SyncSender<Value>, id: u64, request: Request) -> Result<()> {
        if request.uri.is_empty() {
            self.entries.retain_mut(|entry| {
                entry.users.retain(|user| *user != id);
                !entry.users.is_empty()
                    || matches!(entry.state, State::Ready(_, until) if until > Instant::now())
            });
            self.start();
            return Ok(());
        }
        if let Some(index) = self.entries.iter().position(|e| {
            e.request == request && !matches!(e.state, State::Ready(_, until) if until <= Instant::now())
        }) {
            let mut entry = self.entries.remove(index).unwrap();
            if let State::Ready(image, _) = &entry.state {
                reply(input, id, Some(image))?;
            }
            entry.users.push(id);
            self.entries.push_back(entry);
            return Ok(());
        }
        if self.client.is_none() {
            self.client = ClientSession::open();
        }
        if self.client.is_none() || !self.reserve(0) {
            return reply(input, id, None);
        }
        self.entries.push_back(Entry {
            request,
            users: vec![id],
            state: State::Queued,
        });
        self.start();
        Ok(())
    }

    pub fn finish(
        &mut self,
        input: &SyncSender<Value>,
        id: u64,
        image: Option<(Raster, Instant)>,
    ) -> Result<()> {
        let Some(index) = self
            .entries
            .iter()
            .position(|e| matches!(e.state, State::Loading {job, ..} if job == id))
        else {
            return Ok(());
        };
        let mut entry = self.entries.remove(index).unwrap();
        let image = image.filter(|(raster, _)| self.reserve(raster.bytes.len()));
        for user in &entry.users {
            reply(input, *user, image.as_ref().map(|(raster, _)| raster))?;
        }
        if let Some((image, until)) = image {
            entry.state = State::Ready(image, until);
            self.entries.push_back(entry);
        }
        self.start();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine, engine::general_purpose::STANDARD};
    use std::sync::mpsc::sync_channel;

    const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGM4Y9wBRAALQAMPYyzFFAAAAABJRU5ErkJggg==";

    fn raster() -> Raster {
        unikit_assets::raster_bytes(STANDARD.decode(PNG).unwrap())
            .filter(Raster::decodes)
            .unwrap()
    }

    #[test]
    fn coalesces_loads_releases_stale_users_and_only_mounts_inline_bytes() {
        let (input, replies) = sync_channel(8);
        let mut images = Images::default();
        let uri = "https://example.invalid/sample.png".to_owned();
        images.entries.push_back(Entry {
            request: Request { uri: uri.clone(), ..Request::default() },
            users: vec![1],
            state: State::Loading {
                job: 1,
                _task: None,
            },
        });
        images.request(&input, 2, Request { uri: uri.clone(), ..Request::default() }).unwrap();
        images.request(&input, 1, Request::default()).unwrap();
        images
            .finish(
                &input,
                1,
                Some((
                    raster(),
                    Instant::now() + std::time::Duration::from_secs(60),
                )),
            )
            .unwrap();
        images.request(&input, 3, Request { uri, ..Request::default() }).unwrap();
        for id in [2, 3] {
            assert_eq!(
                replies.try_recv().unwrap(),
                json!({"type":"image","id":id,"width":2,"height":1})
            );
        }
        assert!(replies.try_recv().is_err());
        assert_eq!(images.entries.len(), 1);
        assert!(images.get("remote:1", MAX_BYTES).is_none());
        assert!(images.get("remote:2", 1).is_none());
        let mut message = json!({"tree":[{"asset":"remote:3", "bounds":[2,1,0,0,2,1]}, {"asset":"https://example.invalid/"}]});
        let mut animations = super::super::Animations::default();
        super::super::mount_assets(
            &mut message,
            std::path::Path::new("/assets"),
            &images,
            &mut animations,
        )
        .unwrap();
        assert_eq!(
            message["tree"][0]["attrs"]["src"],
            format!("data:image/png;base64,{PNG}")
        );
        assert!(!message.to_string().contains("asset"));
        assert!(!message.to_string().contains("https:"));
    }

    #[test]
    fn cancelled_completion_cannot_replace_a_new_request_for_the_same_uri() {
        let (input, replies) = sync_channel(4);
        let mut images = Images::default();
        for job in [1, 2] {
            images.entries.push_back(Entry {
                request: Request { uri: "https://example.invalid/retry".into(), ..Request::default() },
                users: vec![job],
                state: State::Loading { job, _task: None },
            });
            if job == 1 {
                images.request(&input, 1, Request::default()).unwrap();
                assert!(images.entries.is_empty());
            }
        }
        images.finish(&input, 1, None).unwrap();
        assert!(replies.try_recv().is_err());
        images
            .finish(&input, 2, Some((raster(), Instant::now())))
            .unwrap();
        assert_eq!(replies.try_recv().unwrap()["id"], 2);
        assert!(images.get("remote:2", MAX_BYTES).is_some());
        images.request(&input, 2, Request::default()).unwrap();
        assert!(images.entries.is_empty());
    }

    #[test]
    fn failed_downloads_are_not_cached_and_active_entries_are_pinned() {
        let (input, replies) = sync_channel(8);
        let mut images = Images::default();
        let uri = "https://example.invalid/fail".to_owned();
        images.entries.push_back(Entry {
            request: Request { uri: uri.clone(), ..Request::default() },
            users: vec![1],
            state: State::Loading {
                job: 1,
                _task: None,
            },
        });
        images.finish(&input, 1, None).unwrap();
        assert_eq!(replies.try_recv().unwrap()["width"], 0);
        assert!(images.entries.is_empty());
        for i in 0..CAPACITY {
            images.entries.push_back(Entry {
                request: Request { uri: i.to_string(), ..Request::default() },
                users: vec![i as u64],
                state: State::Ready(
                    raster(),
                    Instant::now() + std::time::Duration::from_secs(60),
                ),
            });
        }
        assert!(!images.reserve(0));
        images.request(&input, 7, Request::default()).unwrap();
        assert!(images.reserve(0));
        assert!(!images.entries.iter().any(|e| e.request.uri == "7"));
        assert!(!images.reserve(MAX_BYTES));
    }

    #[test]
    fn image_transport_enforces_loopback_and_response_limits() {
        use std::io::{BufRead, BufReader, Write};
        use std::net::TcpListener;
        use std::time::Duration;
        if let Ok(addr) = std::env::var("UNIKIT_TEST_IMAGE_ADDR") {
            let mut client = ClientSession::open().unwrap();
            let mut fetch = |uri: &str| {
                let (tx, rx) = sync_channel(1);
                let _task = client.fetch_image(uri, move |bytes| tx.send(bytes).unwrap());
                rx.recv_timeout(Duration::from_secs(3)).unwrap()
            };
            assert!(fetch("http://example.invalid/").is_none());
            let url = format!("http://{addr}/sample");
            assert_eq!(
                fetch(&url).unwrap(),
                (raster().bytes, Duration::from_secs(45))
            );
            assert_eq!(fetch(&url).unwrap().1, Duration::ZERO);
            assert_eq!(fetch(&url).unwrap().1, Duration::ZERO);
            assert_eq!(fetch(&url).unwrap().1, Duration::from_secs(300));
            for _ in 0..3 {
                assert!(fetch(&url).is_none());
            }
            return;
        }
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = server.local_addr().unwrap();
        let worker = std::thread::spawn(move || {
            for status in [
                "200 OK\r\nCache-Control: max-age=60\r\nAge: 15",
                "200 OK\r\nCache-Control: max-age=60, no-store",
                "200 OK\r\nCache-Control: max-age=60\r\nCache-Control: No-Cache",
                "200 OK\r\nCache-Control: max-age=86400",
                "404 Not Found",
                "302 Found\r\nLocation: /sample",
                "200 OK\r\nContent-Length: 4194305",
            ] {
                let (mut stream, _) = server.accept().unwrap();
                for line in BufReader::new(&stream).lines() {
                    if line.unwrap().is_empty() {
                        break;
                    }
                }
                write!(stream, "HTTP/1.1 {status}\r\nConnection: close\r\n\r\n").unwrap();
                let _ = stream.write_all(&raster().bytes);
            }
        });
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", std::thread::current().name().unwrap()])
            .env("UNIKIT_TEST_IMAGE_ADDR", addr.to_string())
            .env("UNIKIT_DESKTOP_XHR_LOOPBACK_PORT", addr.port().to_string())
            .status()
            .unwrap();
        assert!(status.success());
        worker.join().unwrap();
    }
}
