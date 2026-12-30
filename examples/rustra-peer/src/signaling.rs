use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::PathBuf;
use std::time::{Duration, Instant};

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Room {
    pub port: u16,
    pub room_id: String,
    pub device_name: String,
    secret: String,
}

pub fn endpoints() -> io::Result<(Ipv4Addr, Ipv4Addr)> {
    match (
        std::env::var_os("UNIKIT_PEER_LOCAL"),
        std::env::var_os("UNIKIT_PEER_REMOTE"),
    ) {
        (None, None) => Ok((Ipv4Addr::LOCALHOST, Ipv4Addr::LOCALHOST)),
        (Some(local), Some(remote)) => {
            vpn_pair(&local.to_string_lossy(), &remote.to_string_lossy())
        }
        _ => Err(io::ErrorKind::InvalidInput.into()),
    }
}

fn vpn_pair(local: &str, remote: &str) -> io::Result<(Ipv4Addr, Ipv4Addr)> {
    let parse = |s: &str| {
        s.parse::<Ipv4Addr>()
            .ok()
            .filter(|ip| matches!(ip.octets(), [100, 64..=127, _, _]))
            .ok_or(io::ErrorKind::InvalidInput)
    };
    let pair = (parse(local)?, parse(remote)?);
    if pair.0 == pair.1 {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(pair)
}

#[test]
fn only_explicit_vpn_pairs() {
    assert!(vpn_pair("100.64.1.1", "100.127.2.2").is_ok());
    for other in ["100.64.1.1", "127.0.0.1", "100.128.1.1", "192.168.1.2", ""] {
        assert!(vpn_pair("100.64.1.1", other).is_err());
    }
}

pub(crate) fn vpn_socket(
    local: Ipv4Addr,
    port: u16,
    kind: socket2::Type,
) -> io::Result<socket2::Socket> {
    use socket2::{Domain, Socket};
    let socket = Socket::new(Domain::IPV4, kind, None)?;
    socket.bind_device(Some(b"tailscale0"))?;
    socket.bind(&std::net::SocketAddr::from((local, port)).into())?;
    Ok(socket)
}

fn registry() -> io::Result<PathBuf> {
    let path = PathBuf::from(std::env::var_os("XDG_RUNTIME_DIR").ok_or(io::ErrorKind::NotFound)?);
    let info = fs::symlink_metadata(&path)?;
    if !path.is_absolute()
        || !info.is_dir()
        || info.uid() != rustix::process::getuid().as_raw()
        || info.mode() & 0o077 != 0
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(path)
}

fn record(port: u16) -> io::Result<PathBuf> {
    Ok(registry()?.join(format!("unikit-peer-{port}.json")))
}

fn lookup(port: u16) -> io::Result<Room> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags((rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::NONBLOCK).bits() as i32)
        .open(record(port)?)?;
    let info = file.metadata()?;
    if !info.is_file()
        || info.nlink() != 1
        || info.uid() != rustix::process::getuid().as_raw()
        || info.mode() & 0o077 != 0
        || info.len() > 1024
        || !matches!(file.try_lock(), Err(fs::TryLockError::WouldBlock))
    {
        return Err(io::ErrorKind::NotFound.into());
    }
    let entry: Room = serde_json::from_reader(file.take(1024))?;
    if entry.port != port || port < 1024 || entry.secret.len() != 32 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(entry)
}

pub fn discover() -> io::Result<Vec<Room>> {
    let mut rooms = Vec::new();
    if !endpoints()?.0.is_loopback() {
        return Ok(rooms);
    }
    for entry in fs::read_dir(registry()?)?.take(1024) {
        let name = entry?.file_name();
        if let Some(port) = name
            .to_str()
            .and_then(|s| s.strip_prefix("unikit-peer-"))
            .and_then(|s| s.strip_suffix(".json"))
            .and_then(|s| s.parse().ok())
            && let Ok(room) = lookup(port)
        {
            rooms.push(room);
        }
        if rooms.len() == 32 {
            break;
        }
    }
    Ok(rooms)
}

pub fn room_code() -> io::Result<String> {
    const ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let bits = getrandom::u32().map_err(|_| io::ErrorKind::Other)?;
    let mut code = String::with_capacity(7);
    for index in 0..6 {
        if index == 3 {
            code.push('-');
        }
        code.push(ALPHABET[((bits >> (5 * index)) & 31) as usize] as char);
    }
    Ok(code)
}

#[test]
fn generated_rooms_fit_the_join_form() {
    for _ in 0..32 {
        let code = room_code().unwrap();
        assert_eq!(code.len(), 7);
        assert_eq!(code.as_bytes()[3], b'-');
        assert!(
            code.replace('-', "")
                .chars()
                .all(|c| "ABCDEFGHJKLMNPQRSTUVWXYZ23456789".contains(c))
        );
    }
}

pub struct Server {
    pub room: Room,
    listener: TcpListener,
    registration: Option<File>,
    remote: Ipv4Addr,
}

impl Server {
    pub fn start(port: u16, room_id: &str, device_name: &str) -> io::Result<Self> {
        if (port != 0 && port < 1024) || room_id.len() > 64 || device_name.len() > 64 {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let (local, remote) = endpoints()?;
        let listener = if local.is_loopback() {
            TcpListener::bind((local, port))?
        } else {
            let socket = vpn_socket(local, port, socket2::Type::STREAM)?;
            socket.listen(4)?;
            socket.into()
        };
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        let mut bytes = [0; 16];
        getrandom::fill(&mut bytes).map_err(|_| io::ErrorKind::Other)?;
        let secret = format!("{:032x}", u128::from_le_bytes(bytes));
        let mut room = Room {
            port,
            room_id: if room_id.is_empty() {
                room_code()?
            } else {
                room_id.into()
            },
            device_name: device_name.into(),
            secret,
        };
        if !local.is_loopback() {
            room.secret.clone_from(&room.room_id);
            return Ok(Self {
                listener,
                room,
                registration: None,
                remote,
            });
        }
        let mut tmp = tempfile::NamedTempFile::new_in(registry()?)?;
        tmp.as_file().try_lock().map_err(io::Error::from)?;
        serde_json::to_writer(&mut tmp, &room)?;
        let registration = tmp.persist(record(port)?)?;
        Ok(Self {
            room,
            listener,
            registration: Some(registration),
            remote,
        })
    }

    pub fn accept(&self) -> io::Result<Option<Link>> {
        match self.listener.accept() {
            Ok((socket, addr)) if addr.ip() == self.remote => {
                Link::new(socket, self.room.clone(), false).map(Some)
            }
            Ok(_) => Ok(None),
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => Ok(None),
            Err(error) => Err(error),
        }
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        if self.registration.is_some()
            && let Ok(path) = record(self.room.port)
        {
            let _ = fs::remove_file(path);
        }
    }
}

#[derive(Serialize, Deserialize)]
pub enum Signal {
    Hello(String, String),
    Welcome,
    Invite,
    Reject,
    Offer(String),
    Answer(String),
    End,
    Media { muted: bool, camera: bool },
}

pub struct Link {
    socket: TcpStream,
    pub room: Room,
    client: bool,
    pub established: bool,
    started: Instant,
    incoming: Vec<u8>,
    outgoing: Vec<u8>,
}

impl Link {
    fn new(socket: TcpStream, room: Room, client: bool) -> io::Result<Self> {
        socket.set_nonblocking(true)?;
        socket.set_nodelay(true)?;
        Ok(Self {
            socket,
            room,
            client,
            started: Instant::now(),
            established: false,
            incoming: vec![],
            outgoing: vec![],
        })
    }

    pub fn connect(port: u16, room_id: &str, device: &str) -> io::Result<Self> {
        let (local, remote) = endpoints()?;
        let room = if local.is_loopback() {
            lookup(port)?
        } else {
            if port < 1024 || room_id.is_empty() || room_id.len() > 64 {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            Room {
                port,
                room_id: room_id.into(),
                device_name: remote.to_string(),
                secret: room_id.into(),
            }
        };
        if room.room_id != room_id || device.len() > 64 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let endpoint = std::net::SocketAddr::from((remote, port));
        let timeout = Duration::from_millis(100);
        let socket = if local.is_loopback() {
            TcpStream::connect_timeout(&endpoint, timeout)?
        } else {
            let socket = vpn_socket(local, 0, socket2::Type::STREAM)?;
            socket.set_nonblocking(true)?;
            if let Err(error) = socket.connect(&endpoint.into())
                && error.raw_os_error() != Some(rustix::io::Errno::INPROGRESS.raw_os_error())
            {
                return Err(error);
            }
            socket.into()
        };
        if socket.local_addr()?.ip() != local {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let mut link = Self::new(socket, room, true)?;
        serde_json::to_writer(
            &mut link.outgoing,
            &Signal::Hello(link.room.secret.clone(), device.into()),
        )?;
        link.outgoing.push(b'\n');
        Ok(link)
    }

    fn flush(&mut self) -> io::Result<()> {
        if self.outgoing.is_empty() {
            return Ok(());
        }
        match self.socket.write(&self.outgoing) {
            Ok(0) => Err(io::ErrorKind::WriteZero.into()),
            Ok(n) => {
                self.outgoing.drain(..n);
                Ok(())
            }
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => Ok(()),
            Err(error) => Err(error),
        }
    }

    pub fn send(&mut self, signal: Signal) -> io::Result<()> {
        if self.outgoing.len() > 16384 {
            return Err(io::ErrorKind::OutOfMemory.into());
        }
        serde_json::to_writer(&mut self.outgoing, &signal)?;
        self.outgoing.push(b'\n');
        self.flush()
    }

    pub fn poll(&mut self) -> io::Result<Option<Signal>> {
        if !self.established && self.started.elapsed() > Duration::from_secs(3) {
            return Err(io::ErrorKind::TimedOut.into());
        }
        if self.client && !self.established {
            if let Some(error) = self.socket.take_error()? {
                return Err(error);
            }
            match self.socket.peer_addr() {
                Err(error) if error.kind() == io::ErrorKind::NotConnected => return Ok(None),
                Err(error) => return Err(error),
                Ok(_) => (),
            }
        }
        self.flush()?;
        if !self.incoming.contains(&b'\n') {
            let mut bytes = [0; 8192];
            match self.socket.read(&mut bytes) {
                Ok(0) => return Err(io::ErrorKind::UnexpectedEof.into()),
                Ok(n) => self.incoming.extend_from_slice(&bytes[..n]),
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => return Ok(None),
                Err(error) => return Err(error),
            }
        }
        if self.incoming.len() > 32768 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let Some(end) = self.incoming.iter().position(|&b| b == b'\n') else {
            return Ok(None);
        };
        let signal = serde_json::from_slice(&self.incoming[..end])?;
        self.incoming.drain(..=end);
        match (&signal, self.established, self.client) {
            (Signal::Hello(secret, device), false, false)
                if device.len() <= 64 && *secret == self.room.secret =>
            {
                self.room.device_name.clone_from(device);
                self.send(Signal::Welcome)?;
                self.established = true;
            }
            (Signal::Welcome, false, true) => self.established = true,
            (Signal::Welcome | Signal::Hello(..), _, _) | (_, false, _) => {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            _ => (),
        }
        Ok(Some(signal))
    }
}
