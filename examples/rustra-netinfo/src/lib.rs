use nix::ifaddrs::getifaddrs;
use nix::net::if_::InterfaceFlags as Flags;
use std::fs;
use std::path::Path;
use unikit_bridge::prelude::*;

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct NetworkQuery {
    requested: String,
}

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct NetworkLink {
    kind: String,
    address: String,
}

fn defaults(routes: &str, ipv6: bool) -> impl Iterator<Item = (u32, &str)> {
    routes.lines().filter_map(move |line| {
        let f: Vec<_> = line.split_whitespace().collect();
        let (name, flags, metric) = if ipv6 {
            if f.len() != 10
                || f[0] != "00000000000000000000000000000000"
                || f[1] != "00"
                || f[3] != "00"
            {
                return None;
            }
            (f[9], f[8], u32::from_str_radix(f[5], 16).ok()?)
        } else {
            if f.len() < 8 || f[1] != "00000000" || f[7] != "00000000" {
                return None;
            }
            (f[0], f[3], f[6].parse().ok()?)
        };
        let flags = u32::from_str_radix(flags, 16).ok()?;
        (flags & 0x201 == 1 && name != "lo").then_some((metric, name))
    })
}

fn kind(name: &str) -> &'static str {
    let dir = Path::new("/sys/class/net").join(name);
    if dir.join("wireless").exists() || dir.join("phy80211").exists() {
        "wifi"
    } else if dir.join("tun_flags").exists()
        || name.starts_with("wg")
        || name.starts_with("tailscale")
    {
        "vpn"
    } else if dir.join("device").exists()
        && fs::read_to_string(dir.join("type")).is_ok_and(|s| s.trim() == "1")
    {
        "ethernet"
    } else {
        "other"
    }
}

#[command]
pub fn linux_network_link(query: NetworkQuery) -> Result<NetworkLink> {
    let interfaces = getifaddrs()
        .map_err(|_| UnikitError::internal("Cannot inspect network interfaces"))?
        .collect::<Vec<_>>();
    for (path, ipv6) in [("/proc/net/route", false), ("/proc/net/ipv6_route", true)] {
        let routes = match fs::read_to_string(path) {
            Ok(text) => text,
            Err(e) if ipv6 && e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return Err(UnikitError::internal("Cannot inspect network routes")),
        };
        let mut candidates = defaults(&routes, ipv6).collect::<Vec<_>>();
        candidates.sort_unstable();
        for (_, name) in candidates {
            let Some(address) = interfaces.iter().find_map(|interface| {
                if interface.interface_name != name
                    || !interface.flags.contains(Flags::IFF_UP | Flags::IFF_RUNNING)
                    || interface.flags.contains(Flags::IFF_LOOPBACK)
                {
                    return None;
                }
                let addr = interface.address.as_ref()?;
                if ipv6 {
                    let ip = addr.as_sockaddr_in6()?.ip();
                    (!ip.is_unspecified() && !ip.is_unicast_link_local() && !ip.is_loopback())
                        .then(|| ip.to_string())
                } else {
                    let ip = addr.as_sockaddr_in()?.ip();
                    (!ip.is_unspecified() && !ip.is_link_local() && !ip.is_loopback())
                        .then(|| ip.to_string())
                }
            }) else {
                continue;
            };
            let kind = kind(name);
            if query.requested.is_empty() || query.requested == kind {
                return Ok(NetworkLink {
                    kind: kind.into(),
                    address,
                });
            }
        }
    }
    Ok(NetworkLink {
        kind: "none".into(),
        address: String::new(),
    })
}

pub fn register_commands(builder: PackageBuilder) -> PackageBuilder {
    register!(builder, linux_network_link)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_active_default_routes() {
        let routes = "eth0 00000000 0100000A 0003 0 0 100 00000000\nlo 00000000 0 1 0 0 0 00000000\nbad 00000000 0 0201 0 0 0 00000000\neth1 00000000 0 0001 0 0 1 000000FF\nshort";
        assert_eq!(defaults(routes, false).collect::<Vec<_>>(), [(100, "eth0")]);
        let v6 = "00000000000000000000000000000000 00 00000000000000000000000000000000 00 00000000000000000000000000000000 000000ff 0 0 00000003 en1";
        assert_eq!(defaults(v6, true).collect::<Vec<_>>(), [(255, "en1")]);
    }
}
