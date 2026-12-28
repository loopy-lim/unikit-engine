use super::MAX_BYTES;
use std::{
    io,
    time::{Duration, Instant},
};

use libc::{c_int, c_short, pollfd};

mod wayland;
mod x11;

const BUDGET: Duration = Duration::from_secs(1);

pub(super) fn read() -> Option<String> {
    let deadline = Deadline::now();
    if std::env::var_os("WAYLAND_DISPLAY").is_some() {
        match wayland::read(deadline) {
            Outcome::Done(text) => text,
            Outcome::Unsupported => x11::read(deadline),
        }
    } else {
        x11::read(deadline)
    }
}

enum Outcome {
    Done(Option<String>),
    Unsupported,
}

#[derive(Clone, Copy)]
struct Deadline(Instant);

impl Deadline {
    fn now() -> Self {
        Self(Instant::now() + BUDGET)
    }

    fn check(self) -> Option<()> {
        (Instant::now() < self.0).then_some(())
    }

    fn wait(self, fd: c_int, events: c_short) -> io::Result<Option<c_short>> {
        let mut poller = pollfd {
            fd,
            events,
            revents: 0,
        };
        loop {
            let remaining = self.0.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Ok(None);
            }
            let timeout = i32::try_from(remaining.as_millis())
                .unwrap_or(i32::MAX)
                .max(1);
            // SAFETY: `poller` outlives the call and holds one valid entry.
            let ready = unsafe { libc::poll(&mut poller, 1, timeout) };
            if ready < 0 {
                let error = io::Error::last_os_error();
                if error.kind() != io::ErrorKind::Interrupted {
                    return Err(error);
                }
            } else {
                return Ok((ready != 0).then_some(poller.revents));
            }
        }
    }
}

fn push(bytes: &mut Vec<u8>, chunk: &[u8]) -> Option<()> {
    let wanted = bytes.len() + chunk.len();
    if wanted > MAX_BYTES {
        return None;
    }
    if wanted > bytes.capacity() {
        let capacity = bytes
            .capacity()
            .saturating_mul(2)
            .max(wanted)
            .min(MAX_BYTES);
        bytes.reserve_exact(capacity - bytes.len());
    }
    bytes.extend_from_slice(chunk);
    Some(())
}

fn timed_out() -> io::Error {
    io::Error::new(io::ErrorKind::TimedOut, "clipboard read deadline")
}
