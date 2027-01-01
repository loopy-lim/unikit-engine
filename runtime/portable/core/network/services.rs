pub struct ClientSession(Option<Box<Transport>>);

pub struct ImageRequest<'a> {
    pub uri: &'a str,
    pub method: &'a str,
    pub body: &'a str,
    pub headers: Vec<(&'a str, &'a str)>,
}

impl Drop for ClientSession {
    fn drop(&mut self) {
        if let Some(transport) = self.0.take() {
            unsafe { fb_http_close(Box::into_raw(transport)) };
        }
    }
}

pub struct Command<'a> {
    pub id: u32,
    pub url: &'a str,
    pub headers: Vec<(&'a str, &'a str)>,
    pub protocols: Vec<&'a str>,
    pub method: &'a str,
    pub body: &'a str,
    pub base64: bool,
    pub timeout: u32,
    pub incremental: bool,
    pub binary: bool,
    pub credentials: bool,
}

pub struct Update {
    pub id: u32,
    pub kind: &'static str,
    pub status: u32,
    pub loaded: u32,
    pub total: i32,
    pub headers: HashMap<String, String>,
    pub text: String,
}

#[cfg(target_os = "linux")]
pub struct ImageTask(JoinHandle<()>);

#[cfg(target_os = "linux")]
impl Drop for ImageTask {
    fn drop(&mut self) {
        self.0.abort();
    }
}

#[cfg(target_os = "linux")]
fn image_lifetime(headers: &HeaderMap) -> Duration {
    let mut lifetime = 0;
    for value in headers.get_all(header::CACHE_CONTROL) {
        let Ok(value) = value.to_str() else {
            return Duration::ZERO;
        };
        for directive in value.split(',') {
            let (name, value) = directive
                .trim()
                .split_once('=')
                .unwrap_or((directive.trim(), ""));
            if name.eq_ignore_ascii_case("no-store") || name.eq_ignore_ascii_case("no-cache") {
                return Duration::ZERO;
            }
            if name.eq_ignore_ascii_case("max-age") {
                lifetime = value.parse::<u64>().unwrap_or(0);
            }
        }
    }
    let age = headers.get(header::AGE).map_or(0, |value| {
        value
            .to_str()
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(u64::MAX)
    });
    Duration::from_secs(lifetime.saturating_sub(age).min(300))
}

impl ClientSession {
    pub fn open() -> Option<Self> {
        initialize();
        let transport = fb_http_open();
        if transport.is_null() {
            return None;
        }
        Some(Self(Some(unsafe { Box::from_raw(transport) })))
    }

    fn transport(&mut self) -> &mut Transport {
        self.0.as_deref_mut().expect("ClientSession dropped")
    }

    #[cfg(target_os = "linux")]
    pub fn fetch_image(
        &mut self,
        uri: &str,
        complete: impl FnOnce(Option<(Vec<u8>, Duration)>) + Send + 'static,
    ) -> Option<ImageTask> {
        self.fetch_image_request(
            ImageRequest {
                uri,
                method: "GET",
                body: "",
                headers: Vec::new(),
            },
            complete,
        )
    }

    #[cfg(target_os = "linux")]
    pub fn fetch_image_request(
        &mut self,
        image: ImageRequest<'_>,
        complete: impl FnOnce(Option<(Vec<u8>, Duration)>) + Send + 'static,
    ) -> Option<ImageTask> {
        static IMAGE_PORT: OnceLock<Option<u16>> = OnceLock::new();
        let image_port = *IMAGE_PORT.get_or_init(|| {
            port("UNIKIT_DESKTOP_IMAGE_LOOPBACK_PORT").or_else(|| PORT.get().copied().flatten())
        });
        let url = (image.uri.len() <= 8192)
            .then(|| permitted(image.uri, image_port, "https", "http"))
            .flatten();
        let Some(url) = url else {
            complete(None);
            return None;
        };
        let method = if image.method.is_empty() {
            Method::GET
        } else {
            match Method::from_bytes(image.method.as_bytes()) {
                Ok(method) => method,
                Err(_) => {
                    complete(None);
                    return None;
                }
            }
        };
        if !matches!(
            method,
            Method::GET | Method::HEAD | Method::DELETE | Method::POST | Method::PUT | Method::PATCH
        ) || ((method == Method::GET || method == Method::HEAD || method == Method::DELETE)
            && !image.body.is_empty())
            || image.body.len() > MAX_BODY
            || image.headers.len() > 64
        {
            complete(None);
            return None;
        }
        let allow_auth = url.scheme() == "https";
        let mut headers = HeaderMap::new();
        let mut remaining = MAX_HEADERS;
        for (name, value) in image.headers {
            if name.is_empty() || name.len() > 256 || value.len() > remaining {
                complete(None);
                return None;
            }
            remaining -= value.len();
            let Ok(name) = HeaderName::from_bytes(name.as_bytes()) else {
                complete(None);
                return None;
            };
            if forbidden(name.as_str())
                || (name == header::AUTHORIZATION && !allow_auth)
                || headers.contains_key(&name)
            {
                complete(None);
                return None;
            }
            let Ok(mut value) = HeaderValue::from_bytes(value.as_bytes()) else {
                complete(None);
                return None;
            };
            value.set_sensitive(name == header::AUTHORIZATION);
            if value.to_str().is_err() {
                complete(None);
                return None;
            }
            headers.insert(name, value);
        }
        let transport = self.transport();
        let mut request = transport
            .client
            .request(method, url)
            .timeout(Duration::from_secs(15));
        if !image.body.is_empty() {
            request = request.body(image.body.to_owned());
        }
        if !headers.is_empty() {
            request = request.headers(headers);
        }
        Some(ImageTask(transport.runtime.spawn(async move {
            let bytes = async {
                let mut response = request.send().await.ok()?;
                if !response.status().is_success()
                    || response
                        .content_length()
                        .is_some_and(|n| n > MAX_REPLY as u64)
                {
                    return None;
                }
                response_headers(response.headers()).ok()?;
                let mut bytes = Vec::new();
                while let Some(chunk) = response.chunk().await.ok()? {
                    if chunk.len() > MAX_REPLY - bytes.len() {
                        return None;
                    }
                    bytes.extend_from_slice(&chunk);
                }
                Some((bytes, image_lifetime(response.headers())))
            }
            .await;
            complete(bytes);
        })))
    }

    pub fn begin(&mut self, cmd: Command<'_>, websocket: bool) -> bool {
        let headers: Vec<_> = cmd
            .headers
            .iter()
            .map(|(key, value)| Header {
                name: Bytes::view(key.as_bytes()),
                value: Bytes::view(value.as_bytes()),
            })
            .collect();
        let transport = self.transport();
        if websocket {
            let protocols: Vec<_> = cmd
                .protocols
                .iter()
                .map(|s| Bytes::view(s.as_bytes()))
                .collect();
            let input = socket::SocketRequest {
                url: Bytes::view(cmd.url.as_bytes()),
                protocols: protocols.as_ptr(),
                protocol_count: protocols.len(),
                headers: headers.as_ptr(),
                count: headers.len(),
            };
            return unsafe { socket::fb_ws_start(transport, cmd.id, &input) == 0 };
        }
        let req = Request {
            id: cmd.id,
            method: Bytes::view(cmd.method.as_bytes()),
            url: Bytes::view(cmd.url.as_bytes()),
            headers: headers.as_ptr(),
            count: headers.len(),
            body: Bytes::view(cmd.body.as_bytes()),
            timeout_ms: cmd.timeout,
            incremental: cmd.incremental.into(),
            binary: cmd.binary.into(),
            body_base64: cmd.base64.into(),
        };
        unsafe { start(transport, &req, cmd.credentials) == 0 }
    }

    pub fn write(&mut self, id: u32, kind: &str, body: &str, code: u32) -> bool {
        let op = match kind {
            "text" => Kind::SocketText as u32,
            "binary" => Kind::SocketBinary as u32,
            "close" => Kind::SocketClose as u32,
            "ping" => 12,
            _ => return false,
        };
        let transport = self.transport();
        unsafe { socket::fb_ws_write(transport, id, op, Bytes::view(body.as_bytes()), code) == 0 }
    }

    pub fn abort(&mut self, id: u32) {
        self.transport().jobs.remove(&id);
    }
    pub fn clear_cookies(&mut self) -> bool {
        self.transport().cookies.clear()
    }

    pub fn drain(&mut self, mut emit: impl FnMut(Update)) {
        self.transport().jobs.retain(|&id, job| {
            loop {
                let event = match job.queue.try_recv() {
                    Ok(event) => event,
                    Err(mpsc::error::TryRecvError::Empty) => return true,
                    Err(mpsc::error::TryRecvError::Disconnected) => {
                        emit(Update {
                            id,
                            kind: "error",
                            status: 0,
                            loaded: 0,
                            total: -1,
                            headers: HashMap::new(),
                            text: String::new(),
                        });
                        return false;
                    }
                };
                let kind = match event.kind {
                    Kind::Headers => "headers",
                    Kind::Data => "data",
                    Kind::Incremental => "chunk",
                    Kind::Progress => "progress",
                    Kind::Done => "done",
                    Kind::Error => "error",
                    Kind::Timeout => "timeout",
                    Kind::SocketOpen => "open",
                    Kind::SocketText => "text",
                    Kind::SocketBinary => "binary",
                    Kind::SocketClose => "closed",
                };
                let headers = event
                    .headers
                    .iter()
                    .filter_map(|(k, v)| Some((k.to_string(), v.to_str().ok()?.to_owned())))
                    .collect();
                let terminal = matches!(
                    event.kind,
                    Kind::Done | Kind::Error | Kind::Timeout | Kind::SocketClose
                );
                emit(Update {
                    id,
                    kind,
                    status: event.status,
                    loaded: event.loaded,
                    total: event.total,
                    headers,
                    text: String::from_utf16_lossy(&event.text),
                });
                if terminal {
                    return false;
                }
                if !job.queue.is_closed() {
                    return true;
                }
            }
        });
    }
}

#[cfg(test)]
mod services_tests {
    use super::*;
    use std::time::Instant;

    fn test_session() -> ClientSession {
        let transport = fb_http_open();
        assert!(!transport.is_null());
        ClientSession(Some(unsafe { Box::from_raw(transport) }))
    }

    #[test]
    fn drop_enforces_shutdown_timeout() {
        let mut session = test_session();
        let blocker = session.transport().runtime.spawn_blocking(|| {
            std::thread::sleep(Duration::from_secs(10));
        });
        drop(blocker);
        let started = Instant::now();
        drop(session);
        assert!(
            started.elapsed() < Duration::from_secs(4),
            "ClientSession drop waited {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn drain_cleans_up_disconnected_jobs() {
        let mut session = test_session();
        let (tx1, rx1) = mpsc::channel(1);
        drop(tx1);
        let task1 = session.transport().runtime.spawn(async {});
        session.transport().jobs.insert(
            1,
            Job {
                task: task1,
                queue: rx1,
                writes: None,
            },
        );
        let (tx2, rx2) = mpsc::channel(1);
        tx2.try_send(Message::new(Kind::Headers)).unwrap();
        drop(tx2);
        let task2 = session.transport().runtime.spawn(async {});
        session.transport().jobs.insert(
            2,
            Job {
                task: task2,
                queue: rx2,
                writes: None,
            },
        );
        let mut seen = Vec::new();
        session.drain(|u| seen.push((u.id, u.kind)));
        assert!(session.transport().jobs.is_empty());
        assert!(seen.contains(&(1, "error")));
        assert!(seen.contains(&(2, "headers")));
        assert!(seen.contains(&(2, "error")));
    }
}
