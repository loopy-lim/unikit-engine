use std::collections::VecDeque;
use std::time::Instant;
use unikit_engine_network::{ClientSession, ImageTask};

const CAPACITY: usize = 64;
const MAX_BYTES: usize = 32 * 1024 * 1024;
const CONCURRENT: usize = 8;

pub type Fetched = (u64, Option<(Vec<u8>, Instant)>);

enum State {
    Queued,
    Loading { job: u64, _task: Option<ImageTask> },
    Ready(Vec<u8>, Instant),
}

struct Entry {
    uri: String,
    users: Vec<u64>,
    state: State,
}

impl Entry {
    fn cost(&self) -> usize {
        match &self.state {
            State::Ready(bytes, _) => bytes.len(),
            _ => 0,
        }
    }

    fn expired(&self) -> bool {
        matches!(self.state, State::Ready(_, until) if until <= Instant::now())
    }
}

pub struct Images<D> {
    client: Option<ClientSession>,
    entries: VecDeque<Entry>,
    dispatch: D,
}

impl<D: Fn(Fetched) + Clone + Send + 'static> Images<D> {
    pub fn new(dispatch: D) -> Self {
        Self {
            client: None,
            entries: VecDeque::new(),
            dispatch,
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
            let Some(&job) = entry.users.first() else {
                continue;
            };
            let dispatch = self.dispatch.clone();
            let task = self
                .client
                .as_mut()
                .unwrap()
                .fetch_image(&entry.uri, move |response| {
                    dispatch((
                        job,
                        response.map(|(bytes, lifetime)| (bytes, Instant::now() + lifetime)),
                    ));
                });
            entry.state = State::Loading { job, _task: task };
        }
    }

    pub fn request(&mut self, id: u64, uri: String, reply: &mut dyn FnMut(u64, Option<&[u8]>)) {
        if uri.is_empty() {
            self.entries.retain_mut(|entry| {
                entry.users.retain(|user| *user != id);
                !entry.users.is_empty()
                    || matches!(entry.state, State::Ready(_, until) if until > Instant::now())
            });
            self.start();
            return;
        }
        if let Some(index) = self
            .entries
            .iter()
            .position(|e| e.uri == uri && !e.expired())
        {
            let mut entry = self.entries.remove(index).unwrap();
            if let State::Ready(bytes, _) = &entry.state {
                reply(id, Some(bytes));
            }
            entry.users.push(id);
            self.entries.push_back(entry);
            return;
        }
        if self.client.is_none() {
            self.client = ClientSession::open();
        }
        if self.client.is_none() || !self.reserve(0) {
            return reply(id, None);
        }
        self.entries.push_back(Entry {
            uri,
            users: vec![id],
            state: State::Queued,
        });
        self.start();
    }

    pub fn finish(
        &mut self,
        id: u64,
        bytes: Option<(Vec<u8>, Instant)>,
        reply: &mut dyn FnMut(u64, Option<&[u8]>),
    ) {
        let Some(index) = self
            .entries
            .iter()
            .position(|e| matches!(e.state, State::Loading { job, .. } if job == id))
        else {
            return;
        };
        let mut entry = self.entries.remove(index).unwrap();
        let bytes = bytes.filter(|(bytes, _)| self.reserve(bytes.len()));
        for user in &entry.users {
            reply(*user, bytes.as_ref().map(|(bytes, _)| bytes.as_slice()));
        }
        if let Some((bytes, until)) = bytes {
            entry.state = State::Ready(bytes, until);
            self.entries.push_back(entry);
        }
        self.start();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::{Receiver, channel};
    use std::time::Duration;

    fn loading(job: u64) -> Entry {
        Entry {
            uri: format!("https://example.invalid/{job}"),
            users: vec![job],
            state: State::Loading { job, _task: None },
        }
    }

    fn ready(uri: &str, bytes: Vec<u8>, user: u64) -> Entry {
        Entry {
            uri: uri.to_owned(),
            users: vec![user],
            state: State::Ready(bytes, Instant::now() + Duration::from_secs(60)),
        }
    }

    fn collector() -> (
        Images<impl Fn(Fetched) + Clone + Send + 'static>,
        Receiver<Fetched>,
    ) {
        let (tx, rx) = channel();
        (
            Images::new(move |fetched| {
                let _ = tx.send(fetched);
            }),
            rx,
        )
    }

    #[test]
    fn coalesces_requests_delivers_raw_bytes_and_serves_cache_hits() {
        let (mut images, rx) = collector();
        let mut entry = loading(1);
        let uri = entry.uri.clone();
        entry.users = vec![1];
        images.entries.push_back(entry);
        let mut replies = Vec::new();
        images.request(2, uri.clone(), &mut |id, bytes| {
            replies.push((id, bytes.map(<[u8]>::to_vec)));
        });
        assert!(replies.is_empty());
        assert_eq!(images.entries[0].users, vec![1, 2]);
        images.finish(
            1,
            Some((vec![7, 8, 9], Instant::now() + Duration::from_secs(60))),
            &mut |id, bytes| replies.push((id, bytes.map(<[u8]>::to_vec))),
        );
        assert_eq!(
            replies,
            vec![(1, Some(vec![7, 8, 9])), (2, Some(vec![7, 8, 9]))]
        );
        images.request(3, uri, &mut |id, bytes| {
            replies.push((id, bytes.map(<[u8]>::to_vec)));
        });
        assert_eq!(replies.pop(), Some((3, Some(vec![7, 8, 9]))));
        assert_eq!(images.entries.len(), 1);
        assert_eq!(images.entries[0].users, vec![1, 2, 3]);
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn release_drops_idle_entries_but_pins_active_and_unexpired_ones() {
        let (mut images, _) = collector();
        images.entries.push_back(loading(1));
        images
            .entries
            .push_back(ready("https://example.invalid/cached", vec![1], 1));
        images
            .entries
            .push_back(ready("https://example.invalid/stale", vec![1], 1));
        if let Some(entry) = images.entries.back_mut()
            && let State::Ready(_, until) = &mut entry.state
        {
            *until = Instant::now();
        }
        images.request(1, String::new(), &mut |_, _| panic!("release replied"));
        let uris: Vec<_> = images.entries.iter().map(|e| e.uri.as_str()).collect();
        assert_eq!(uris, ["https://example.invalid/cached"]);
    }

    #[test]
    fn cancelled_completion_cannot_replace_a_new_request_for_the_same_uri() {
        let (mut images, _) = collector();
        images.entries.push_back(loading(1));
        images.entries.push_back(loading(2));
        images.request(1, String::new(), &mut |_, _| panic!("release replied"));
        assert!(images.entries.len() == 1);
        images.finish(1, None, &mut |_, _| panic!("cancelled job replied"));
        let mut replies = Vec::new();
        images.finish(2, Some((vec![5], Instant::now())), &mut |id, bytes| {
            replies.push((id, bytes.map(<[u8]>::to_vec)));
        });
        assert_eq!(replies, vec![(2, Some(vec![5]))]);
        assert!(images.entries.len() == 1);
    }

    #[test]
    fn failed_downloads_are_not_cached_and_budget_is_enforced() {
        let (mut images, _) = collector();
        images.entries.push_back(loading(1));
        let mut replies = Vec::new();
        images.finish(1, None, &mut |id, bytes| {
            replies.push((id, bytes.is_some()));
        });
        assert_eq!(replies, vec![(1, false)]);
        assert!(images.entries.is_empty());
        images.entries.push_back(loading(100));
        for i in 0..CAPACITY {
            images.entries.push_back(ready(
                &format!("https://example.invalid/{i}"),
                vec![0; 16],
                i as u64,
            ));
        }
        assert!(!images.reserve(0));
        images.request(100, String::new(), &mut |_, _| panic!("release replied"));
        assert!(!images.reserve(0));
        images.request(7, String::new(), &mut |_, _| panic!("release replied"));
        assert!(images.reserve(0));
        assert!(
            !images
                .entries
                .iter()
                .any(|e| e.uri == "https://example.invalid/7")
        );
        assert!(!images.reserve(MAX_BYTES));
    }

    #[test]
    fn image_transport_returns_raw_bytes_and_refuses_external_http() {
        use std::io::{BufRead, BufReader, Write};
        use std::net::TcpListener;
        const PNG: [u8; 68] = [
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x01, 0x08, 0x04, 0x00, 0x00,
            0x00, 0x63, 0x38, 0x63, 0xd8, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x08,
            0xd7, 0x63, 0x60, 0x63, 0xdc, 0x01, 0x00, 0x03, 0x00, 0x0c, 0xf2, 0x31, 0x45, 0x14,
            0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
        ];
        if let Ok(addr) = std::env::var("UNIKIT_TEST_IMAGE_ADDR") {
            let (mut images, rx) = collector();
            images.request(8, "http://example.invalid/x.png".to_owned(), &mut |_, _| {
                panic!("refused request replied synchronously")
            });
            images.request(7, format!("http://{addr}/sample"), &mut |_, _| {
                panic!("network request replied synchronously")
            });
            assert_eq!(rx.recv_timeout(Duration::from_secs(3)).unwrap(), (8, None));
            let (job, bytes) = rx.recv_timeout(Duration::from_secs(3)).unwrap();
            assert_eq!(job, 7);
            let (bytes, lifetime) = bytes.unwrap();
            assert_eq!(bytes, PNG);
            assert!(
                lifetime > Instant::now() && lifetime <= Instant::now() + Duration::from_secs(60)
            );
            return;
        }
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = server.local_addr().unwrap();
        let worker = std::thread::spawn(move || {
            let (mut stream, _) = server.accept().unwrap();
            for line in BufReader::new(&stream).lines() {
                if line.unwrap().is_empty() {
                    break;
                }
            }
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nCache-Control: max-age=60\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                PNG.len()
            )
            .unwrap();
            stream.write_all(&PNG).unwrap();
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
