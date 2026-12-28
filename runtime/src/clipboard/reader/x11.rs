use std::{io, os::fd::AsRawFd};

use libc::{POLLIN, POLLOUT};
use x11rb::{
    COPY_DEPTH_FROM_PARENT, COPY_FROM_PARENT, NONE,
    connection::Connection,
    protocol::{
        Event,
        xproto::{
            Atom, AtomEnum, ConnectionExt as _, CreateWindowAux, EventMask, Property, Time,
            WindowClass,
        },
    },
    reexports::x11rb_protocol::{parse_display::parse_display, xauth::get_auth},
    rust_connection::{DefaultStream, PollMode, RustConnection, Stream},
    utils::RawFdContainer,
};

use super::{Deadline, MAX_BYTES, push, timed_out};

x11rb::atom_manager! {
    Atoms: AtomCookies {
        CLIPBOARD,
        INCR,
        UTF8_STRING,
        UTF8_MIME_0: b"text/plain;charset=utf-8",
        UTF8_MIME_1: b"text/plain;charset=UTF-8",
        STRING,
        TEXT,
        TEXT_MIME_UNKNOWN: b"text/plain",
        PROPERTY,
    }
}

type Conn = RustConnection<DeadlineStream<DefaultStream>>;

enum Answer {
    Refused,
    Text(Vec<u8>, Atom),
}

pub(super) fn read(deadline: Deadline) -> Option<String> {
    let (conn, screen) = connect(deadline)?;
    let root = conn.setup().roots.get(screen)?.root;
    let window = conn.generate_id().ok()?;
    conn.create_window(
        COPY_DEPTH_FROM_PARENT,
        window,
        root,
        0,
        0,
        1,
        1,
        0,
        WindowClass::COPY_FROM_PARENT,
        COPY_FROM_PARENT,
        &CreateWindowAux::new().event_mask(EventMask::PROPERTY_CHANGE),
    )
    .ok()?;
    let atoms = Atoms::new(&conn).ok()?.reply().ok()?;
    if conn
        .get_selection_owner(atoms.CLIPBOARD)
        .ok()?
        .reply()
        .ok()?
        .owner
        == NONE
    {
        return Some(String::new());
    }
    let targets = [
        atoms.UTF8_STRING,
        atoms.UTF8_MIME_0,
        atoms.UTF8_MIME_1,
        atoms.STRING,
        atoms.TEXT,
        atoms.TEXT_MIME_UNKNOWN,
    ];
    for target in targets {
        match selection(&conn, window, &atoms, target)? {
            Answer::Refused => continue,
            Answer::Text(bytes, encoding) => return text(bytes, encoding == atoms.STRING),
        }
    }
    Some(String::new())
}

fn connect(deadline: Deadline) -> Option<(Conn, usize)> {
    let display = parse_display(None).ok()?;
    let screen = usize::from(display.screen);
    for address in display.connect_instruction() {
        let Ok((stream, (family, host))) = DefaultStream::connect(&address) else {
            continue;
        };
        let (auth_name, auth_data) = get_auth(family, &host, display.display)
            .ok()
            .flatten()
            .unwrap_or_default();
        let conn = RustConnection::connect_to_stream_with_auth_info(
            DeadlineStream {
                inner: stream,
                deadline,
            },
            screen,
            auth_name,
            auth_data,
        )
        .ok()?;
        return Some((conn, screen));
    }
    None
}

fn selection(conn: &Conn, window: u32, atoms: &Atoms, target: Atom) -> Option<Answer> {
    conn.delete_property(window, atoms.PROPERTY).ok()?;
    conn.convert_selection(
        window,
        atoms.CLIPBOARD,
        target,
        atoms.PROPERTY,
        Time::CURRENT_TIME,
    )
    .ok()?;
    conn.flush().ok()?;
    let reply = loop {
        conn.stream().deadline.check()?;
        match conn.wait_for_event().ok()? {
            Event::SelectionNotify(event) if event.requestor == window => {
                if event.property != atoms.PROPERTY || event.target != target {
                    return Some(Answer::Refused);
                }
                break conn
                    .get_property(
                        true,
                        window,
                        atoms.PROPERTY,
                        AtomEnum::ANY,
                        0,
                        (MAX_BYTES / 4) as u32,
                    )
                    .ok()?
                    .reply()
                    .ok()?;
            }
            Event::Error(_) => return None,
            _ => {}
        }
    };
    if reply.type_ == atoms.INCR {
        let minimum = reply.value32()?.next()? as usize;
        if minimum > MAX_BYTES || reply.bytes_after != 0 {
            return None;
        }
        return chunks(conn, window, atoms, target, minimum);
    }
    if !compatible(atoms, target, reply.type_) || reply.format != 8 || reply.bytes_after != 0 {
        return None;
    }
    Some(Answer::Text(reply.value, reply.type_))
}

fn compatible(atoms: &Atoms, target: Atom, encoding: Atom) -> bool {
    encoding == target
        || (target == atoms.TEXT && [atoms.STRING, atoms.UTF8_STRING].contains(&encoding))
}

fn chunks(conn: &Conn, window: u32, atoms: &Atoms, target: Atom, minimum: usize) -> Option<Answer> {
    let mut bytes = Vec::new();
    let mut encoding = None;
    loop {
        conn.stream().deadline.check()?;
        match conn.wait_for_event().ok()? {
            Event::PropertyNotify(event)
                if event.window == window
                    && event.atom == atoms.PROPERTY
                    && event.state == Property::NEW_VALUE =>
            {
                let reply = conn
                    .get_property(
                        true,
                        window,
                        atoms.PROPERTY,
                        AtomEnum::ANY,
                        0,
                        (MAX_BYTES - bytes.len()).div_ceil(4) as u32,
                    )
                    .ok()?
                    .reply()
                    .ok()?;
                if reply.bytes_after != 0
                    || reply.format != 8
                    || !compatible(atoms, target, reply.type_)
                    || *encoding.get_or_insert(reply.type_) != reply.type_
                {
                    return None;
                }
                if reply.value.is_empty() {
                    return (bytes.len() >= minimum).then_some(Answer::Text(bytes, reply.type_));
                }
                push(&mut bytes, &reply.value)?;
            }
            Event::Error(_) => return None,
            _ => {}
        }
    }
}

fn text(bytes: Vec<u8>, latin1: bool) -> Option<String> {
    if !latin1 {
        return String::from_utf8(bytes).ok();
    }
    let expanded = bytes.len() + bytes.iter().filter(|&&byte| byte >= 0x80).count();
    if expanded > MAX_BYTES {
        return None;
    }
    Some(bytes.into_iter().map(char::from).collect())
}

struct DeadlineStream<S> {
    inner: S,
    deadline: Deadline,
}

impl<S: Stream + AsRawFd> Stream for DeadlineStream<S> {
    fn poll(&self, mode: PollMode) -> io::Result<()> {
        let events =
            if mode.readable() { POLLIN } else { 0 } | if mode.writable() { POLLOUT } else { 0 };
        self.deadline
            .wait(self.inner.as_raw_fd(), events)?
            .ok_or_else(timed_out)?;
        Ok(())
    }

    fn read(&self, buf: &mut [u8], fds: &mut Vec<RawFdContainer>) -> io::Result<usize> {
        self.inner.read(buf, fds)
    }

    fn write(&self, buf: &[u8], fds: &mut Vec<RawFdContainer>) -> io::Result<usize> {
        self.inner.write(buf, fds)
    }

    fn write_vectored(
        &self,
        bufs: &[io::IoSlice<'_>],
        fds: &mut Vec<RawFdContainer>,
    ) -> io::Result<usize> {
        self.inner.write_vectored(bufs, fds)
    }
}
