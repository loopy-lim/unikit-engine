use serde_json::Value;
use std::io::{self, BufRead, Read, Write};
use std::sync::{
    OnceLock,
    mpsc::{self, SyncSender, TrySendError},
};
use unikit_network::{ClientSession, drain, handle};

enum Event {
    Input(Value),
    Ready,
    Stop,
}
static CHANNEL: OnceLock<SyncSender<Event>> = OnceLock::new();

#[unsafe(no_mangle)]
extern "C" fn fb_http_ready() -> i32 {
    match CHANNEL.get().map(|tx| tx.try_send(Event::Ready)) {
        Some(Ok(()) | Err(TrySendError::Full(_))) => 0,
        _ => 1,
    }
}

fn read(tx: SyncSender<Event>) {
    let mut input = io::stdin().lock();
    loop {
        let mut line = Vec::new();
        if input
            .by_ref()
            .take(8 * 1024 * 1024)
            .read_until(b'\n', &mut line)
            .is_err()
            || line.last() != Some(&b'\n')
        {
            break;
        }
        let Ok(m) = serde_json::from_slice(&line) else {
            break;
        };
        if tx.send(Event::Input(m)).is_err() {
            return;
        }
    }
    let _ = tx.send(Event::Stop);
}

fn main() -> io::Result<()> {
    let (tx, rx) = mpsc::sync_channel(16);
    CHANNEL.set(tx.clone()).ok();
    let root = std::env::args_os().nth(1).map(std::path::PathBuf::from);
    let mut session =
        ClientSession::open().ok_or_else(|| io::Error::other("Cannot open network runtime"))?;
    std::thread::spawn(move || read(tx));
    let mut out = io::BufWriter::new(io::stdout());
    for event in rx {
        match event {
            Event::Stop => break,
            Event::Input(m) => {
                if let Some(reply) = handle(&mut session, &m, root.as_deref()) {
                    writeln!(out, "{reply}")?;
                }
            }
            Event::Ready => {}
        }
        let mut result = Ok(());
        drain(&mut session, |event| {
            if result.is_ok() {
                result = writeln!(out, "{event}");
            }
        });
        result?;
        out.flush()?;
    }
    Ok(())
}
