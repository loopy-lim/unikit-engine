use reqwest::Url;
use std::{
    cell::RefCell,
    env, fs,
    io::{self, Read},
    os::unix::fs::MetadataExt,
    process::ExitCode,
    sync::OnceLock,
    thread,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{UnixListener, UnixStream},
    runtime::{Builder, Runtime},
    sync::oneshot,
    time::timeout,
};

const MAX: usize = 8192;
static CONFIG: OnceLock<(String, String)> = OnceLock::new();

fn address() -> Option<String> {
    let target = env::var("FB_LINK_TARGET").ok()?;
    if target.len() != 64
        || !target
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
    {
        return None;
    }
    Some(format!("\0unikit.url.{}.{target}", unsafe {
        libc::geteuid()
    }))
}

fn valid_scheme(scheme: &str) -> bool {
    scheme.len() <= 63
        && scheme
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_lowercase)
        && scheme
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"+.-".contains(&c))
        && !matches!(scheme, "file" | "data" | "javascript" | "blob")
}

fn valid_url(bytes: &[u8], scheme: Option<&str>) -> bool {
    let Ok(raw) = str::from_utf8(bytes) else {
        return false;
    };
    if bytes.len() > MAX
        || raw
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == '\\')
        || raw.split('%').skip(1).any(|s| {
            !s.as_bytes()
                .get(..2)
                .is_some_and(|b| b.iter().all(u8::is_ascii_hexdigit))
        })
    {
        return false;
    }
    Url::parse(raw).is_ok_and(|url| {
        valid_scheme(url.scheme())
            && scheme.is_none_or(|allowed| allowed == url.scheme())
            && url.username().is_empty()
            && url.password().is_none()
    })
}

fn check_peer(stream: &UnixStream) -> io::Result<()> {
    let peer = stream.peer_cred()?;
    let pid = peer
        .pid()
        .filter(|&pid| pid > 0)
        .ok_or(io::ErrorKind::PermissionDenied)?;
    if peer.uid() != unsafe { libc::geteuid() } {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let local = fs::metadata("/proc/self/exe")?;
    let remote = fs::metadata(format!("/proc/{pid}/exe"))?;
    if (local.dev(), local.ino()) != (remote.dev(), remote.ino()) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

fn runtime() -> io::Result<Runtime> {
    Builder::new_current_thread().enable_all().build()
}

fn send() -> io::Result<()> {
    let endpoint = address().ok_or(io::ErrorKind::InvalidInput)?;
    let mut bytes = Vec::new();
    io::stdin().take(MAX as u64 + 1).read_to_end(&mut bytes)?;
    if !valid_url(&bytes, None) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    runtime()?.block_on(async {
        timeout(Duration::from_secs(2), async {
            let mut stream = UnixStream::connect(endpoint).await?;
            check_peer(&stream)?;
            stream.write_all(&bytes).await?;
            stream.shutdown().await?;
            if stream.read_u8().await? == 1 {
                Ok(())
            } else {
                Err(io::ErrorKind::ConnectionRefused.into())
            }
        })
        .await?
    })
}

pub(super) fn initialize() -> Option<ExitCode> {
    let mut args = env::args_os();
    if args.nth(1).as_deref() == Some(std::ffi::OsStr::new("link")) {
        return Some(if args.next().is_none() && send().is_ok() {
            ExitCode::SUCCESS
        } else {
            ExitCode::FAILURE
        });
    }
    if let Ok(scheme) = env::var("FB_LINK_SCHEME") {
        let Some(endpoint) = address().filter(|_| valid_scheme(&scheme)) else {
            return Some(ExitCode::FAILURE);
        };
        let _ = CONFIG.set((endpoint, scheme));
    }
    None
}

async fn receive(mut stream: UnixStream, scheme: &str, session: u64) -> io::Result<()> {
    unsafe extern "C" {
        fn fb_link_enqueue(session: u64, bytes: *const u8, length: u32) -> i32;
    }
    check_peer(&stream)?;
    let mut bytes = Vec::new();
    (&mut stream)
        .take(MAX as u64 + 1)
        .read_to_end(&mut bytes)
        .await?;
    let accepted = valid_url(&bytes, Some(scheme))
        && unsafe { fb_link_enqueue(session, bytes.as_ptr(), bytes.len() as u32) } == 0;
    stream.write_u8(u8::from(accepted)).await
}

struct Listener {
    stop: oneshot::Sender<()>,
    worker: thread::JoinHandle<()>,
}

thread_local! {
    static LISTENER: RefCell<Option<Listener>> = const { RefCell::new(None) };
}

fn listen(endpoint: &str, scheme: &'static str, session: u64) -> io::Result<Listener> {
    let rt = runtime()?;
    let socket = {
        let _guard = rt.enter();
        UnixListener::bind(endpoint)?
    };
    let (stop, stopped) = oneshot::channel();
    let worker = thread::Builder::new()
        .name("link-listener".into())
        .spawn(move || {
            rt.spawn(async move {
                loop {
                    match socket.accept().await {
                        Ok((stream, _)) => {
                            let _ = timeout(
                                Duration::from_millis(500),
                                receive(stream, scheme, session),
                            )
                            .await;
                        }
                        Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
                    }
                }
            });
            let _ = rt.block_on(stopped);
        })?;
    Ok(Listener { stop, worker })
}

#[unsafe(no_mangle)]
extern "C" fn fb_link_listen(session: u64) -> i32 {
    let Some((endpoint, scheme)) = CONFIG.get() else {
        return 0;
    };
    std::panic::catch_unwind(|| {
        LISTENER.with_borrow_mut(|slot| {
            if session == 0 || slot.is_some() {
                return 1;
            }
            match listen(endpoint, scheme, session) {
                Ok(listener) => {
                    *slot = Some(listener);
                    0
                }
                Err(_) => 1,
            }
        })
    })
    .unwrap_or(1)
}

#[unsafe(no_mangle)]
extern "C" fn fb_link_stop() {
    if let Some(listener) = LISTENER.take() {
        let _ = listener.stop.send(());
        let _ = listener.worker.join();
    }
}
