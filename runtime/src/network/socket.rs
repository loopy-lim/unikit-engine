use super::{
    Bytes, Header, Job, Kind, MAX_BODY, MAX_HEADERS, Message, Sender, Transport, permitted, port,
    request_headers,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use futures_util::{SinkExt, StreamExt};
use std::{
    collections::VecDeque,
    panic::{AssertUnwindSafe, catch_unwind},
    sync::{Arc, OnceLock},
    time::Duration,
};
use tokio::{
    sync::{OwnedSemaphorePermit, Semaphore, mpsc},
    time::{Instant, timeout, timeout_at},
};
use tokio_tungstenite::tungstenite::Message as Frame;
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{
        client::IntoClientRequest,
        handshake::client::Request,
        http::header,
        protocol::{CloseFrame, WebSocketConfig},
    },
};

static PORT: OnceLock<Option<u16>> = OnceLock::new();
const IO_LIMIT: Duration = Duration::from_secs(15);
const CLOSE_LIMIT: Duration = Duration::from_secs(2);
const PING: u32 = 12;
const READ_AHEAD: usize = 16;
const WRITE_SLOTS: usize = 1024;
const WRITE_BYTES: usize = 4 * MAX_BODY;

struct Write {
    frame: Frame,
    _budget: OwnedSemaphorePermit,
}

pub(super) struct Outbox {
    queue: mpsc::Sender<Write>,
    bytes: Arc<Semaphore>,
}

pub(super) fn initialize() {
    let _ = PORT.set(port("UNIKIT_DESKTOP_WS_LOOPBACK_PORT"));
}

#[repr(C)]
pub(super) struct SocketRequest {
    pub(super) url: Bytes,
    pub(super) protocols: *const Bytes,
    pub(super) protocol_count: usize,
    pub(super) headers: *const Header,
    pub(super) count: usize,
}

const _: () =
    assert!(size_of::<SocketRequest>() == 48 && std::mem::offset_of!(SocketRequest, headers) == 32);

impl SocketRequest {
    unsafe fn build(&self) -> Option<Request> {
        let raw = std::str::from_utf8(unsafe { self.url.get(8192)? }).ok()?;
        if raw.contains('#') {
            return None;
        }
        let url = permitted(raw, PORT.get().copied().flatten(), "wss", "ws")?;
        let mut request = url.as_str().into_client_request().ok()?;
        if self.count != 0 {
            let fields = unsafe { request_headers(self.headers, self.count, false)? };
            if fields
                .keys()
                .any(|name| name.as_str().starts_with("sec-websocket-"))
            {
                return None;
            }
            request.headers_mut().extend(fields);
        }
        if self.protocol_count != 0 {
            if self.protocol_count > 16 || self.protocols.is_null() || !self.protocols.is_aligned()
            {
                return None;
            }
            let mut offered = Vec::new();
            for field in unsafe { std::slice::from_raw_parts(self.protocols, self.protocol_count) }
            {
                let bytes = unsafe { field.get(128)? };
                let token = std::str::from_utf8(bytes).ok()?;
                if token.is_empty()
                    || !bytes
                        .iter()
                        .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(b))
                    || offered.contains(&token)
                {
                    return None;
                }
                offered.push(token);
            }
            request.headers_mut().insert(
                header::SEC_WEBSOCKET_PROTOCOL,
                offered.join(", ").parse().ok()?,
            );
        }
        Some(request)
    }
}

fn signal(kind: Kind, value: &str) -> Message {
    Message {
        text: value.encode_utf16().collect(),
        ..Message::new(kind)
    }
}

async fn run(
    request: Request,
    sender: &Sender,
    mut writes: mpsc::Receiver<Write>,
    pending: &mut VecDeque<Message>,
) -> Result<Message, ()> {
    let config = WebSocketConfig::default()
        .max_frame_size(Some(MAX_BODY))
        .max_message_size(Some(MAX_BODY))
        .max_write_buffer_size(MAX_BODY * 2);
    let (mut socket, response) = timeout(
        IO_LIMIT,
        connect_async_with_config(request, Some(config), true),
    )
    .await
    .map_err(|_| ())?
    .map_err(|_| ())?;
    let headers = response.headers();
    if headers.len() > 64
        || headers
            .iter()
            .map(|(k, v)| k.as_str().len() + v.len())
            .sum::<usize>()
            > MAX_HEADERS
        || headers.contains_key(header::SEC_WEBSOCKET_EXTENSIONS)
        || [
            header::SEC_WEBSOCKET_PROTOCOL,
            header::SEC_WEBSOCKET_ACCEPT,
            header::UPGRADE,
            header::CONNECTION,
        ]
        .iter()
        .any(|k| headers.get_all(k).iter().count() > 1)
    {
        return Err(());
    }
    let protocol = headers
        .get(header::SEC_WEBSOCKET_PROTOCOL)
        .map_or(Ok(""), |v| v.to_str())
        .map_err(|_| ())?;
    sender.send(signal(Kind::SocketOpen, protocol)).await?;
    let mut deadline = None;
    let mut buffered = 0;
    loop {
        let input = async {
            if let Some(end) = deadline {
                timeout_at(end, socket.next()).await.map_err(|_| ())
            } else {
                Ok(socket.next().await)
            }
        };
        tokio::select! {
            write = writes.recv(), if deadline.is_none() => {
                let write = write.ok_or(())?;
                let limit = if write.frame.is_close() {
                    pending.clear();
                    buffered = 0;
                    deadline = Some(Instant::now() + CLOSE_LIMIT);
                    CLOSE_LIMIT
                } else {
                    IO_LIMIT
                };
                timeout(limit, socket.send(write.frame)).await.map_err(|_| ())?.map_err(|_| ())?;
            }
            slot = sender.0.reserve(), if !pending.is_empty() => {
                let message = pending.pop_front().ok_or(())?;
                buffered -= message.text.len();
                Sender::publish(slot.map_err(|_| ())?, message)?;
            }
            incoming = input, if pending.len() < READ_AHEAD && buffered < MAX_BODY / 2 => {
                let frame = incoming?.ok_or(())?.map_err(|_| ())?;
                let message = match frame {
                    Frame::Close(reply) => {
                        if deadline.is_none() {
                            timeout(CLOSE_LIMIT, socket.flush()).await.map_err(|_| ())?.map_err(|_| ())?;
                        }
                        let (code, reason) = reply.map_or((1005, String::new()), |r| (u16::from(r.code), r.reason.to_string()));
                        let mut done = signal(Kind::SocketClose, &reason);
                        done.status = u32::from(code);
                        return Ok(done);
                    }
                    _ if deadline.is_some() => continue,
                    Frame::Text(text) => signal(Kind::SocketText, &text),
                    Frame::Binary(bytes) => signal(Kind::SocketBinary, &STANDARD.encode(bytes)),
                    Frame::Ping(_) => {
                        timeout(IO_LIMIT, socket.flush()).await.map_err(|_| ())?.map_err(|_| ())?;
                        continue;
                    }
                    _ => continue,
                };
                buffered += message.text.len();
                pending.push_back(message);
            }
        }
    }
}

#[unsafe(no_mangle)]
pub(super) unsafe extern "C" fn fb_ws_start(
    transport: *mut Transport,
    id: u32,
    input: *const SocketRequest,
) -> i32 {
    let started = catch_unwind(AssertUnwindSafe(|| {
        let transport = unsafe { transport.as_mut()? };
        if transport.jobs.len() >= 8 || transport.jobs.contains_key(&id) {
            return None;
        }
        let request = unsafe { input.as_ref()?.build()? };
        let (tx, queue) = mpsc::channel(1);
        let (outgoing, rx) = mpsc::channel(WRITE_SLOTS + 2);
        let writes = Outbox {
            queue: outgoing,
            bytes: Arc::new(Semaphore::new(WRITE_BYTES)),
        };
        let task = transport.runtime.spawn(async move {
            let sender = Sender(tx);
            let mut pending = VecDeque::new();
            let done = run(request, &sender, rx, &mut pending)
                .await
                .unwrap_or_else(|_| Message::new(Kind::Error));
            for message in pending {
                if sender.send(message).await.is_err() {
                    return;
                }
            }
            let _ = sender.send(done).await;
        });
        transport.jobs.insert(
            id,
            Job {
                task,
                queue,
                writes: Some(writes),
            },
        );
        Some(())
    }));
    i32::from(!matches!(started, Ok(Some(()))))
}

#[unsafe(no_mangle)]
pub(super) unsafe extern "C" fn fb_ws_write(
    transport: *mut Transport,
    id: u32,
    kind: u32,
    payload: Bytes,
    code: u32,
) -> i32 {
    let sent = catch_unwind(AssertUnwindSafe(|| {
        let job = unsafe { transport.as_mut()? }.jobs.get(&id)?;
        let writes = job.writes.as_ref()?;
        let slot = match writes.queue.try_reserve() {
            Ok(slot) => slot,
            Err(mpsc::error::TrySendError::Closed(())) => return Some(()),
            Err(mpsc::error::TrySendError::Full(())) => return None,
        };
        let reserved = match kind {
            k if k == Kind::SocketClose as u32 => 0,
            PING => 1,
            _ => 2,
        };
        if writes.queue.capacity() < reserved {
            return None;
        }
        let frame = match kind {
            k if k == Kind::SocketText as u32 => Frame::text(
                std::str::from_utf8(unsafe { payload.get(MAX_BODY)? })
                    .ok()?
                    .to_owned(),
            ),
            k if k == Kind::SocketBinary as u32 => {
                let bytes = STANDARD
                    .decode(unsafe { payload.get(MAX_BODY.div_ceil(3) * 4)? })
                    .ok()?;
                if bytes.len() > MAX_BODY {
                    return None;
                }
                Frame::binary(bytes)
            }
            k if k == Kind::SocketClose as u32 && matches!(code, 1000 | 3000..=4999) => {
                let reason = std::str::from_utf8(unsafe { payload.get(123)? }).ok()?;
                Frame::Close(Some(CloseFrame {
                    code: (code as u16).into(),
                    reason: reason.to_owned().into(),
                }))
            }
            PING if payload.length == 0 => Frame::Ping(Default::default()),
            _ => return None,
        };
        let size = if frame.is_close() {
            0
        } else {
            frame.len() as u32
        };
        let budget = writes.bytes.clone().try_acquire_many_owned(size).ok()?;
        slot.send(Write {
            frame,
            _budget: budget,
        });
        Some(())
    }));
    i32::from(!matches!(sent, Ok(Some(()))))
}
