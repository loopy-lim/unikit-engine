use base64::{Engine as _, engine::general_purpose::STANDARD};
use reqwest::{
    Client, Method, RequestBuilder, Url,
    header::{self, HeaderMap, HeaderName, HeaderValue},
};
use std::{
    collections::HashMap,
    panic::{AssertUnwindSafe, catch_unwind},
    ptr,
    sync::OnceLock,
    time::Duration,
};
use tokio::{runtime::Runtime, sync::mpsc, task::JoinHandle};

#[cfg(any(target_os = "macos", feature = "desktop-services", feature = "cookies"))]
#[path = "network/cookies.rs"]
mod cookies;
#[path = "network/socket.rs"]
mod socket;

const MAX_BODY: usize = 1024 * 1024;
const MAX_REPLY: usize = 4 * MAX_BODY;
const MAX_HEADERS: usize = 16384;
static PORT: OnceLock<Option<u16>> = OnceLock::new();

fn port(name: &str) -> Option<u16> {
    std::env::var(name).ok().and_then(|s| {
        s.parse::<u16>()
            .ok()
            .filter(|p| *p != 0 && p.to_string() == s)
    })
}

pub(super) fn initialize() {
    let _ = PORT.set(port("UNIKIT_DESKTOP_XHR_LOOPBACK_PORT"));
    socket::initialize();
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Bytes {
    data: *const u8,
    length: usize,
}

impl Bytes {
    fn view(value: &[u8]) -> Self {
        Self {
            data: value.as_ptr(),
            length: value.len(),
        }
    }
    unsafe fn get(&self, max: usize) -> Option<&[u8]> {
        if self.length > max || self.data.is_null() {
            return None;
        }
        Some(unsafe { std::slice::from_raw_parts(self.data, self.length) })
    }
}

#[repr(C)]
struct Header {
    name: Bytes,
    value: Bytes,
}

#[repr(C)]
struct Request {
    method: Bytes,
    url: Bytes,
    body: Bytes,
    headers: *const Header,
    count: usize,
    id: u32,
    timeout_ms: u32,
    incremental: u32,
    binary: u32,
    body_base64: u32,
}

#[repr(u32)]
#[derive(Clone, Copy)]
enum Kind {
    Headers = 1,
    Data,
    Incremental,
    Progress,
    Done,
    Error,
    Timeout,
    SocketOpen,
    SocketText,
    SocketBinary,
    SocketClose,
}

#[repr(C)]
struct Event {
    kind: Kind,
    status: u32,
    loaded: u32,
    total: i32,
    headers: *const Header,
    count: usize,
    text: *const u16,
    units: usize,
}

const _: () = {
    assert!(size_of::<Request>() == 88 && std::mem::offset_of!(Request, body_base64) == 80);
    assert!(size_of::<Header>() == 32);
    assert!(size_of::<Event>() == 48 && std::mem::offset_of!(Event, text) == 32);
};

fn permitted(raw: &str, port: Option<u16>, secure: &str, clear: &str) -> Option<Url> {
    if raw
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || c == '\\')
    {
        return None;
    }
    let (scheme, rest) = raw.split_once("://")?;
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let mut url = Url::parse(raw).ok()?;
    if !url.has_host() || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    match scheme {
        s if s == secure => (),
        s if s == clear => {
            let allowed = port?;
            if url.port_or_known_default()? != allowed
                || !(authority == format!("127.0.0.1:{allowed}")
                    || authority == format!("[::1]:{allowed}"))
            {
                return None;
            }
        }
        _ => return None,
    }
    url.set_fragment(None);
    Some(url)
}

fn forbidden(name: &str) -> bool {
    name.starts_with("proxy-")
        || matches!(
            name,
            "host"
                | "connection"
                | "content-length"
                | "transfer-encoding"
                | "te"
                | "trailer"
                | "upgrade"
                | "keep-alive"
                | "expect"
                | "accept-encoding"
                | "content-encoding"
                | "cookie"
                | "cookie2"
                | "__proto__"
        )
}

impl Request {
    unsafe fn build(
        &self,
        client: &Client,
        #[cfg(any(target_os = "macos", feature = "desktop-services", feature = "cookies"))] cookies: Option<
            &cookies::Jar,
        >,
    ) -> Option<RequestBuilder> {
        if self.id == 0
            || self.incremental > 1
            || self.binary > 1
            || self.timeout_ms > 60_000
            || self.count > 64
        {
            return None;
        }
        let raw = std::str::from_utf8(unsafe { self.url.get(8192)? }).ok()?;
        let url = permitted(raw, PORT.get().copied().flatten(), "https", "http")?;
        let portable = cfg!(any(target_os = "macos", feature = "desktop-services", feature = "cookies"));
        let allow_auth = portable && url.scheme() == "https";
        #[cfg(any(target_os = "macos", feature = "desktop-services", feature = "cookies"))]
        let cookie = cookies.and_then(|jar| jar.header(&url));
        let method = Method::from_bytes(unsafe { self.method.get(8)? }).ok()?;
        let mut builder = match method {
            Method::GET | Method::HEAD | Method::DELETE
                if (method != Method::DELETE || portable)
                    && self.body.length == 0
                    && self.body_base64 == 0 =>
            {
                client.request(method, url)
            }
            Method::POST | Method::PUT | Method::PATCH => {
                let bytes = match self.body_base64 {
                    0 => unsafe { self.body.get(MAX_BODY)? }.to_vec(),
                    1 => {
                        let encoded = unsafe { self.body.get(MAX_BODY.div_ceil(3) * 4)? };
                        let decoded = STANDARD.decode(encoded).ok()?;
                        if decoded.len() > MAX_BODY {
                            return None;
                        }
                        decoded
                    }
                    _ => return None,
                };
                client.request(method, url).body(bytes)
            }
            _ => return None,
        };
        if self.count != 0 {
            builder =
                builder.headers(unsafe { request_headers(self.headers, self.count, allow_auth)? });
        }
        #[cfg(any(target_os = "macos", feature = "desktop-services", feature = "cookies"))]
        if let Some(cookie) = cookie {
            builder = builder.header(header::COOKIE, cookie);
        }
        Some(builder)
    }
}

unsafe fn request_headers(
    input: *const Header,
    count: usize,
    allow_auth: bool,
) -> Option<HeaderMap> {
    if count > 64 || input.is_null() || !input.is_aligned() {
        return None;
    }
    let mut remaining = MAX_HEADERS;
    let mut headers = HeaderMap::new();
    for field in unsafe { std::slice::from_raw_parts(input, count) } {
        let key = unsafe { field.name.get(256)? };
        remaining = remaining.checked_sub(key.len())?;
        let bytes = unsafe { field.value.get(remaining)? };
        remaining -= bytes.len();
        let name = HeaderName::from_bytes(key).ok()?;
        if forbidden(name.as_str())
            || (name == header::AUTHORIZATION && !allow_auth)
            || headers.contains_key(&name)
        {
            return None;
        }
        let mut value = HeaderValue::from_bytes(bytes).ok()?;
        value.set_sensitive(name == header::AUTHORIZATION);
        value.to_str().ok()?;
        headers.insert(name, value);
    }
    Some(headers)
}

struct Message {
    kind: Kind,
    status: u32,
    loaded: u32,
    total: i32,
    headers: HeaderMap,
    text: Vec<u16>,
}

impl Message {
    fn new(kind: Kind) -> Self {
        Self {
            kind,
            status: 0,
            loaded: 0,
            total: -1,
            headers: HeaderMap::new(),
            text: Vec::new(),
        }
    }
}

struct Sender(mpsc::Sender<Message>);

impl Sender {
    async fn send(&self, message: Message) -> Result<(), ()> {
        Self::publish(self.0.reserve().await.map_err(|_| ())?, message)
    }

    fn publish(slot: mpsc::Permit<'_, Message>, message: Message) -> Result<(), ()> {
        unsafe extern "C" {
            fn fb_http_ready() -> i32;
        }
        slot.send(message);
        match unsafe { fb_http_ready() } {
            0 => Ok(()),
            _ => Err(()),
        }
    }
}

fn response_headers(input: &HeaderMap) -> Result<HeaderMap, ()> {
    if input.len() > 64
        || input
            .get_all(header::CONTENT_ENCODING)
            .iter()
            .any(|h| !h.as_bytes().eq_ignore_ascii_case(b"identity"))
    {
        return Err(());
    }
    let mut output = HeaderMap::<HeaderValue>::new();
    let mut remaining = MAX_HEADERS;
    for (key, value) in input {
        remaining = remaining
            .checked_sub(key.as_str().len() + value.as_bytes().len())
            .ok_or(())?;
        if matches!(key.as_str(), "set-cookie" | "set-cookie2" | "__proto__") {
            continue;
        }
        let value = value.to_str().map_err(|_| ())?;
        if let Some(first) = output.get_mut(key) {
            *first =
                HeaderValue::from_str(&format!("{}, {value}", first.to_str().map_err(|_| ())?))
                    .map_err(|_| ())?;
        } else {
            output.insert(key, HeaderValue::from_str(value).map_err(|_| ())?);
        }
    }
    Ok(output)
}

fn prefix(bytes: &[u8], final_chunk: bool) -> Result<&str, ()> {
    match std::str::from_utf8(bytes) {
        Ok(text) => Ok(text),
        Err(e) if !final_chunk && e.error_len().is_none() => {
            std::str::from_utf8(&bytes[..e.valid_up_to()]).map_err(|_| ())
        }
        _ => Err(()),
    }
}

async fn receive(
    request: RequestBuilder,
    sender: &Sender,
    incremental: bool,
    binary: bool,
    #[cfg(any(target_os = "macos", feature = "desktop-services", feature = "cookies"))] cookies: Option<cookies::Jar>,
) -> Result<(), ()> {
    let mut response = request.send().await.map_err(|_| ())?;
    if (response.status().is_redirection()
        && response.status() != reqwest::StatusCode::NOT_MODIFIED)
        || response
            .content_length()
            .is_some_and(|n| n > MAX_REPLY as u64)
    {
        return Err(());
    }
    let total = response.content_length().map_or(-1, |n| n as i32);
    let headers = response_headers(response.headers())?;
    #[cfg(any(target_os = "macos", feature = "desktop-services", feature = "cookies"))]
    if let Some(jar) = cookies {
        jar.store(response.url(), response.headers());
    }
    sender
        .send(Message {
            status: response.status().as_u16().into(),
            text: response.url().as_str().encode_utf16().collect(),
            headers,
            ..Message::new(Kind::Headers)
        })
        .await?;
    let mut loaded = 0;
    let mut buffer = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| ())? {
        if chunk.len() > MAX_REPLY - loaded {
            return Err(());
        }
        loaded += chunk.len();
        buffer.extend_from_slice(&chunk);
        if incremental && !chunk.is_empty() {
            let mut part = Message::new(if binary {
                Kind::Progress
            } else {
                Kind::Incremental
            });
            if !binary {
                let text = prefix(&buffer, false)?;
                if text.is_empty() {
                    continue;
                }
                part.text = text.encode_utf16().collect();
                buffer.drain(..text.len());
            }
            part.loaded = loaded as u32;
            part.total = total;
            sender.send(part).await?;
        }
    }
    if binary || !incremental || loaded == 0 {
        let mut data = Message::new(Kind::Data);
        data.text = if binary {
            STANDARD.encode(buffer).encode_utf16().collect()
        } else {
            prefix(&buffer, true)?.encode_utf16().collect()
        };
        sender.send(data).await?;
    } else if !buffer.is_empty() {
        return Err(());
    }
    Ok(())
}

struct Job {
    task: JoinHandle<()>,
    queue: mpsc::Receiver<Message>,
    writes: Option<socket::Outbox>,
}

impl Drop for Job {
    fn drop(&mut self) {
        self.task.abort();
    }
}

struct Transport {
    jobs: HashMap<u32, Job>,
    client: Client,
    #[cfg(any(target_os = "macos", feature = "desktop-services", feature = "cookies"))]
    cookies: cookies::Jar,
    runtime: Runtime,
}

#[unsafe(no_mangle)]
extern "C" fn fb_http_open() -> *mut Transport {
    catch_unwind(|| {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .worker_threads(2)
            .thread_name("rn-network")
            .build()
            .ok()?;
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .pool_max_idle_per_host(0)
            .build()
            .ok()?;
        Some(Box::into_raw(Box::new(Transport {
            jobs: HashMap::new(),
            #[cfg(any(target_os = "macos", feature = "desktop-services", feature = "cookies"))]
            cookies: cookies::Jar::default(),
            client,
            runtime,
        })))
    })
    .ok()
    .flatten()
    .unwrap_or(ptr::null_mut())
}

#[unsafe(no_mangle)]
unsafe extern "C" fn fb_http_close(transport: *mut Transport) {
    if transport.is_null() {
        return;
    }
    let _ = catch_unwind(AssertUnwindSafe(|| {
        let Transport {
            jobs,
            client,
            runtime,
            ..
        } = *unsafe { Box::from_raw(transport) };
        drop(jobs);
        drop(client);
        runtime.shutdown_timeout(Duration::from_secs(1));
    }));
}

#[unsafe(no_mangle)]
unsafe extern "C" fn fb_http_start(transport: *mut Transport, request: *const Request) -> i32 {
    unsafe { start(transport, request, false) }
}

#[cfg(any(target_os = "macos", feature = "cookies", all(test, feature = "desktop-services")))]
#[cfg_attr(any(target_os = "macos", feature = "cookies"), unsafe(no_mangle))]
unsafe extern "C" fn fb_http_start_with_credentials(
    transport: *mut Transport,
    request: *const Request,
    with_credentials: u32,
) -> i32 {
    if with_credentials > 1 {
        return 1;
    }
    unsafe { start(transport, request, with_credentials == 1) }
}

#[cfg(any(target_os = "macos", feature = "cookies", all(test, feature = "desktop-services")))]
#[cfg_attr(any(target_os = "macos", feature = "cookies"), unsafe(no_mangle))]
unsafe extern "C" fn fb_http_clear_cookies(transport: *mut Transport) -> i32 {
    catch_unwind(AssertUnwindSafe(|| {
        i32::from(unsafe { transport.as_ref() }.is_some_and(|t| t.cookies.clear()))
    }))
    .unwrap_or(0)
}

unsafe fn start(transport: *mut Transport, request: *const Request, _credentials: bool) -> i32 {
    let started = catch_unwind(AssertUnwindSafe(|| {
        let transport = unsafe { transport.as_mut()? };
        let input = unsafe { request.as_ref()? };
        if transport.jobs.len() >= 8 || transport.jobs.contains_key(&input.id) {
            return None;
        }
        #[cfg(any(target_os = "macos", feature = "desktop-services", feature = "cookies"))]
        let cookies = _credentials.then(|| transport.cookies.clone());
        let request = unsafe {
            input.build(
                &transport.client,
                #[cfg(any(target_os = "macos", feature = "desktop-services", feature = "cookies"))]
                cookies.as_ref(),
            )?
        };
        let (incremental, binary) = (input.incremental == 1, input.binary == 1);
        let ms = if input.timeout_ms == 0 {
            15_000
        } else {
            input.timeout_ms
        };
        let (tx, queue) = mpsc::channel(1);
        let sender = Sender(tx);
        let task = transport.runtime.spawn(async move {
            let work = receive(
                request,
                &sender,
                incremental,
                binary,
                #[cfg(any(target_os = "macos", feature = "desktop-services", feature = "cookies"))]
                cookies,
            );
            let kind = match tokio::time::timeout(Duration::from_millis(ms.into()), work).await {
                Ok(Ok(())) => Kind::Done,
                Ok(Err(())) => Kind::Error,
                Err(_) => Kind::Timeout,
            };
            let _ = sender.send(Message::new(kind)).await;
        });
        transport.jobs.insert(
            input.id,
            Job {
                task,
                queue,
                writes: None,
            },
        );
        Some(())
    }));
    i32::from(!matches!(started, Ok(Some(()))))
}

#[unsafe(no_mangle)]
unsafe extern "C" fn fb_http_abort(transport: *mut Transport, id: u32) {
    if let Some(client) = unsafe { transport.as_mut() } {
        client.jobs.remove(&id);
    }
}

struct Packet {
    message: Message,
    fields: Vec<Header>,
}

#[unsafe(no_mangle)]
unsafe extern "C" fn fb_http_take(
    transport: *mut Transport,
    id: u32,
    output: *mut Event,
) -> *mut Packet {
    let packet = catch_unwind(AssertUnwindSafe(|| {
        let client = unsafe { transport.as_mut()? };
        if output.is_null() || !output.is_aligned() {
            return None;
        }
        let message = client.jobs.get_mut(&id)?.queue.try_recv().ok()?;
        let mut packet = Box::new(Packet {
            message,
            fields: Vec::new(),
        });
        let m = &packet.message;
        for (key, value) in &m.headers {
            packet.fields.push(Header {
                name: Bytes::view(key.as_str().as_bytes()),
                value: Bytes::view(value.as_bytes()),
            });
        }
        let event = Event {
            kind: m.kind,
            status: m.status,
            loaded: m.loaded,
            total: m.total,
            headers: packet.fields.as_ptr(),
            count: packet.fields.len(),
            text: m.text.as_ptr(),
            units: m.text.len(),
        };
        unsafe { output.write(event) };
        Some(Box::into_raw(packet))
    }));
    packet.ok().flatten().unwrap_or(ptr::null_mut())
}

#[unsafe(no_mangle)]
unsafe extern "C" fn fb_http_release(packet: *mut Packet) {
    if !packet.is_null() {
        drop(unsafe { Box::from_raw(packet) });
    }
}
