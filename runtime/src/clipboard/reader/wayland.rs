use std::{
    io::{self, Read},
    os::fd::AsRawFd,
};

use libc::{POLLERR, POLLIN, POLLNVAL};
use wl_clipboard_rs::paste::{ClipboardType, Error, MimeType, Seat, get_contents};

use super::{Deadline, Outcome, push};

const CHUNK: usize = 8192;

pub(super) fn read(deadline: Deadline) -> Outcome {
    match get_contents(ClipboardType::Regular, Seat::Unspecified, MimeType::Text) {
        Ok((pipe, _)) => Outcome::Done(drain(pipe, deadline)),
        Err(Error::ClipboardEmpty | Error::NoMimeType) => Outcome::Done(Some(String::new())),
        Err(
            Error::NoSeats
            | Error::SocketOpenError(_)
            | Error::WaylandConnection(_)
            | Error::WaylandCommunication(_)
            | Error::MissingProtocol { .. },
        ) => Outcome::Unsupported,
        Err(_) => Outcome::Done(None),
    }
}

fn drain(mut pipe: impl Read + AsRawFd, deadline: Deadline) -> Option<String> {
    let fd = pipe.as_raw_fd();
    // SAFETY: Plain fcntl calls on a descriptor owned by `pipe`.
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        return None;
    }
    let mut bytes = Vec::new();
    let mut chunk = [0; CHUNK];
    loop {
        deadline.check()?;
        match pipe.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => push(&mut bytes, &chunk[..read])?,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                let ready = deadline.wait(fd, POLLIN).ok()??;
                if ready & (POLLERR | POLLNVAL) != 0 {
                    return None;
                }
            }
            Err(_) => return None,
        }
    }
    String::from_utf8(bytes).ok()
}
