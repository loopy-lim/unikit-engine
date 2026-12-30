use std::io::{self, ErrorKind};
use std::net::{Ipv4Addr, UdpSocket};

pub(super) struct Relay {
    ice: UdpSocket,
    vpn: UdpSocket,
    remote: Ipv4Addr,
}

impl Relay {
    pub fn new(local: Ipv4Addr, remote: Ipv4Addr) -> io::Result<Self> {
        let vpn: UdpSocket = crate::signaling::vpn_socket(local, 0, socket2::Type::DGRAM)?.into();
        let ice = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0))?;
        ice.set_nonblocking(true)?;
        vpn.set_nonblocking(true)?;
        Ok(Self { ice, vpn, remote })
    }

    pub fn advertise(&self, sdp: &str, port: u16) -> io::Result<String> {
        self.ice.connect((Ipv4Addr::LOCALHOST, port))?;
        let addr = self.vpn.local_addr()?;
        Ok(rewrite(sdp, &addr.ip().to_string(), addr.port()))
    }

    pub fn receive(&self, sdp: &str, port: u16) -> io::Result<String> {
        self.vpn.connect((self.remote, port))?;
        Ok(rewrite(sdp, "127.0.0.1", self.ice.local_addr()?.port()))
    }

    pub fn pump(&self) -> io::Result<()> {
        let mut data = [0; 65536];
        for (from, to) in [(&self.ice, &self.vpn), (&self.vpn, &self.ice)] {
            for _ in 0..128 {
                match from.recv(&mut data) {
                    Ok(n) => {
                        to.send(&data[..n])?;
                    }
                    Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                    Err(e) => return Err(e),
                }
            }
        }
        Ok(())
    }
}

fn rewrite(sdp: &str, address: &str, port: u16) -> String {
    let mut result = String::new();
    let port = port.to_string();
    for line in sdp.lines() {
        if line.starts_with("c=") {
            result.push_str("c=IN IP4 ");
            result.push_str(address);
        } else if line.starts_with("m=") || line.starts_with("a=candidate:") {
            let mut fields: Vec<_> = line.split(' ').collect();
            if line.starts_with("m=") {
                fields[1] = &port;
            } else {
                fields[4] = address;
                fields[5] = &port;
            }
            result.push_str(&fields.join(" "));
        } else {
            result.push_str(line);
        }
        result.push_str("\r\n");
    }
    result
}
