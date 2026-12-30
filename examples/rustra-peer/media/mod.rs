mod relay;
use std::{ffi::c_int, net::Ipv4Addr, ptr::NonNull};

pub const SAMPLE_RATE: u32 = 48_000;
pub const FRAME_SAMPLES: usize = 960;
pub const WIDTH: usize = 160;
pub const HEIGHT: usize = 120;
const RGB_BYTES: usize = WIDTH * HEIGHT * 3;
const MAX_SDP_BYTES: usize = 4096;
const ERROR_BYTES: usize = 512;

enum MediaPeer {}

unsafe extern "C" {
    fn unikit_rustra_media_new(out: *mut *mut MediaPeer, error: *mut u8, size: usize) -> c_int;
    fn unikit_rustra_media_drop(peer: *mut MediaPeer);
    fn unikit_rustra_media_connected(peer: *const MediaPeer) -> bool;
    fn unikit_rustra_media_offer(
        peer: *mut MediaPeer,
        out: *mut u8,
        capacity: usize,
        error: *mut u8,
        size: usize,
    ) -> c_int;
    fn unikit_rustra_media_accept(
        peer: *mut MediaPeer,
        offer: *const u8,
        len: usize,
        out: *mut u8,
        capacity: usize,
        error: *mut u8,
        size: usize,
    ) -> c_int;
    fn unikit_rustra_media_answer(
        peer: *mut MediaPeer,
        answer: *const u8,
        len: usize,
        error: *mut u8,
        size: usize,
    ) -> c_int;
    fn unikit_rustra_media_send(
        peer: *mut MediaPeer,
        pcm: *const i16,
        error: *mut u8,
        size: usize,
    ) -> c_int;
    fn unikit_rustra_media_receive(
        peer: *mut MediaPeer,
        pcm: *mut i16,
        error: *mut u8,
        size: usize,
    ) -> c_int;
    fn unikit_rustra_media_send_video(
        peer: *mut MediaPeer,
        rgb: *const u8,
        length: usize,
        error: *mut u8,
        size: usize,
    ) -> c_int;
    fn unikit_rustra_media_receive_video(
        peer: *mut MediaPeer,
        rgb: *mut u8,
        length: usize,
        error: *mut u8,
        size: usize,
    ) -> c_int;
}

#[derive(PartialEq, Eq)]
enum Phase {
    Fresh,
    Offered,
    Negotiated,
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Network {
    Loopback,
    Lan(Ipv4Addr),
}

impl Network {
    fn accepts(self, address: Ipv4Addr) -> bool {
        match self {
            Self::Loopback => address == Ipv4Addr::LOCALHOST,
            Self::Lan(expected) => expected == address,
        }
    }

    fn requirement(self) -> &'static str {
        match self {
            Self::Loopback => "one shared UDP IPv4 loopback port",
            Self::Lan(_) => "one shared UDP port on a private IPv4 LAN address",
        }
    }
}

pub struct Peer {
    native: NonNull<MediaPeer>,
    phase: Phase,
    network: Network,
    relay: Option<relay::Relay>,
}

// The handle is uniquely owned. Native callbacks only access their separately synchronized inbox.
unsafe impl Send for Peer {}

impl Peer {
    pub fn new() -> Result<Self, String> {
        Self::open(Network::Loopback)
    }

    pub fn paired(local: Ipv4Addr, remote: Ipv4Addr) -> Result<Self, String> {
        let mut peer = Self::open(Network::Lan(remote))?;
        peer.relay = Some(relay::Relay::new(local, remote).map_err(|e| e.to_string())?);
        Ok(peer)
    }

    fn open(network: Network) -> Result<Self, String> {
        let mut peer = std::ptr::null_mut();
        native_call(|error, size| unsafe { unikit_rustra_media_new(&mut peer, error, size) })?;
        Ok(Self {
            native: NonNull::new(peer).ok_or("native media constructor returned no peer")?,
            phase: Phase::Fresh,
            network,
            relay: None,
        })
    }

    pub fn offer(&mut self) -> Result<String, String> {
        self.require(Phase::Fresh, "offer needs a new peer")?;
        self.phase = Phase::Failed;
        let native = self.native.as_ptr();
        let offer = self.local_sdp(|out, capacity, error, size| unsafe {
            unikit_rustra_media_offer(native, out, capacity, error, size)
        })?;
        self.phase = Phase::Offered;
        Ok(offer)
    }

    pub fn accept(&mut self, offer: &str) -> Result<String, String> {
        self.require(Phase::Fresh, "accept needs a new peer")?;
        let offer = self.remote_sdp(offer)?;
        self.phase = Phase::Failed;
        let native = self.native.as_ptr();
        let answer = self.local_sdp(|out, capacity, error, size| unsafe {
            unikit_rustra_media_accept(
                native,
                offer.as_ptr(),
                offer.len(),
                out,
                capacity,
                error,
                size,
            )
        })?;
        self.phase = Phase::Negotiated;
        Ok(answer)
    }

    pub fn answer(&mut self, answer: &str) -> Result<(), String> {
        self.require(Phase::Offered, "answer needs a local offer")?;
        let answer = self.remote_sdp(answer)?;
        self.phase = Phase::Failed;
        native_call(|error, size| unsafe {
            unikit_rustra_media_answer(
                self.native.as_ptr(),
                answer.as_ptr(),
                answer.len(),
                error,
                size,
            )
        })?;
        self.phase = Phase::Negotiated;
        Ok(())
    }

    pub fn connected(&self) -> bool {
        self.phase == Phase::Negotiated
            && self.relay.as_ref().is_none_or(|relay| relay.pump().is_ok())
            && unsafe { unikit_rustra_media_connected(self.native.as_ptr()) }
    }

    pub fn send_frame(&mut self, samples: &[i16]) -> Result<(), String> {
        if samples.len() != FRAME_SAMPLES {
            return Err(format!(
                "expected {FRAME_SAMPLES} mono PCM samples, got {}",
                samples.len()
            ));
        }
        self.require(Phase::Negotiated, "send_frame needs a negotiated peer")?;
        native_call(|error, size| unsafe {
            unikit_rustra_media_send(self.native.as_ptr(), samples.as_ptr(), error, size)
        })?;
        Ok(())
    }

    pub fn receive_frame(&mut self) -> Result<Option<Vec<i16>>, String> {
        let mut pcm = [0; FRAME_SAMPLES];
        match native_call(|error, size| unsafe {
            unikit_rustra_media_receive(self.native.as_ptr(), pcm.as_mut_ptr(), error, size)
        })? {
            0 => Ok(None),
            FRAME_SAMPLES => Ok(Some(pcm.to_vec())),
            size => Err(format!("unexpected decoded frame size: {size}")),
        }
    }

    #[cfg(test)]
    pub fn send_test_frame(&mut self) -> Result<(), String> {
        let samples = std::array::from_fn::<_, FRAME_SAMPLES, _>(|i| {
            let phase = std::f32::consts::TAU * 1000.0 * i as f32 / SAMPLE_RATE as f32;
            (phase.sin() * 12_000.0) as i16
        });
        self.send_frame(&samples)
    }

    #[cfg(test)]
    pub fn receive_test_frame(&mut self) -> Result<Option<Vec<i16>>, String> {
        self.receive_frame()
    }

    pub fn send_video(&mut self, rgb: &[u8]) -> Result<(), String> {
        if rgb.len() != RGB_BYTES {
            return Err(format!(
                "expected {RGB_BYTES} RGB24 bytes, got {}",
                rgb.len()
            ));
        }
        self.require(Phase::Negotiated, "send_video needs a negotiated peer")?;
        native_call(|error, size| unsafe {
            unikit_rustra_media_send_video(
                self.native.as_ptr(),
                rgb.as_ptr(),
                rgb.len(),
                error,
                size,
            )
        })?;
        Ok(())
    }

    pub fn receive_video(&mut self) -> Result<Option<Vec<u8>>, String> {
        let mut rgb = vec![0; RGB_BYTES];
        match native_call(|error, size| unsafe {
            unikit_rustra_media_receive_video(
                self.native.as_ptr(),
                rgb.as_mut_ptr(),
                rgb.len(),
                error,
                size,
            )
        })? {
            0 => Ok(None),
            RGB_BYTES => Ok(Some(rgb)),
            size => Err(format!("unexpected decoded RGB24 frame size: {size}")),
        }
    }

    fn local_sdp(
        &self,
        call: impl FnOnce(*mut u8, usize, *mut u8, usize) -> c_int,
    ) -> Result<String, String> {
        let sdp = gathered_sdp(call)?;
        let port = validate_sdp(&sdp, Network::Loopback)?;
        match &self.relay {
            Some(relay) => relay.advertise(&sdp, port).map_err(|e| e.to_string()),
            None => Ok(sdp),
        }
    }

    fn remote_sdp(&self, sdp: &str) -> Result<String, String> {
        let port = validate_sdp(sdp, self.network)?;
        match &self.relay {
            Some(relay) => relay.receive(sdp, port).map_err(|e| e.to_string()),
            None => Ok(sdp.into()),
        }
    }

    fn require(&self, phase: Phase, error: &str) -> Result<(), String> {
        if self.phase == phase {
            Ok(())
        } else {
            Err(error.into())
        }
    }
}

impl Drop for Peer {
    fn drop(&mut self) {
        unsafe { unikit_rustra_media_drop(self.native.as_ptr()) }
    }
}

fn native_call(call: impl FnOnce(*mut u8, usize) -> c_int) -> Result<usize, String> {
    let mut error = [0; ERROR_BYTES];
    let result = call(error.as_mut_ptr(), error.len());
    if result < 0 {
        let end = error.iter().position(|&b| b == 0).unwrap_or(error.len());
        return Err(String::from_utf8_lossy(&error[..end]).into_owned());
    }
    Ok(result as usize)
}

fn gathered_sdp(
    call: impl FnOnce(*mut u8, usize, *mut u8, usize) -> c_int,
) -> Result<String, String> {
    let mut sdp = [0; MAX_SDP_BYTES];
    let len = native_call(|error, size| call(sdp.as_mut_ptr(), sdp.len(), error, size))?;
    let sdp = std::str::from_utf8(sdp.get(..len).ok_or("invalid native SDP size")?)
        .map_err(|_| "invalid native SDP encoding")?;
    Ok(sdp.replace("a=ice-options:ice2,trickle\r\n", "a=ice-options:ice2\r\n"))
}

fn port(text: &str) -> Option<u16> {
    if !text.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    text.parse().ok().filter(|&n| n != 0)
}

fn validate_sdp(sdp: &str, network: Network) -> Result<u16, String> {
    if sdp.len() > MAX_SDP_BYTES {
        return Err("SDP exceeds the supported size".into());
    }
    let lines: Vec<_> = sdp.lines().collect();
    if lines
        .iter()
        .any(|line| !line.bytes().all(|b| (b' '..=b'~').contains(&b)))
    {
        return Err("invalid SDP line".into());
    }
    let sections: Vec<_> = lines
        .iter()
        .enumerate()
        .filter_map(|(i, line)| line.starts_with("m=").then_some(i))
        .collect();
    let [audio_start, video_start] = sections.as_slice() else {
        return Err("SDP needs exactly one audio and one video track".into());
    };
    let session = &lines[..*audio_start];
    let audio = &lines[*audio_start..*video_start];
    let video = &lines[*video_start..];
    validate_session(session)?;

    let audio_port = media_port(audio[0], "m=audio", "111");
    let video_port = media_port(video[0], "m=video", "96");
    let [audio @ .., candidate, "a=end-of-candidates"] = &audio[1..] else {
        return Err("bundled SDP needs one completed ICE candidate on its audio section".into());
    };
    let (candidate_address, candidate_port) = candidate_endpoint(candidate)
        .ok_or("bundled SDP needs one UDP IPv4 host candidate on its audio section")?;
    let transport = candidate_address;
    if !network.accepts(candidate_address) {
        return Err(format!("SDP candidate must be {}", network.requirement()));
    }
    if audio_port.is_none() || audio_port != video_port || audio_port != Some(candidate_port) {
        return Err(format!("bundled SDP needs {}", network.requirement()));
    }
    const H264_FMT: &str =
        "a=fmtp:96 packetization-mode=1;profile-level-id=42c01f;level-asymmetry-allowed=1";
    validate_track(
        audio,
        transport,
        &["a=mid:audio", "a=rtpmap:111 opus/48000/2"],
        |line| line.starts_with("a=fmtp:111 "),
    )?;
    validate_track(
        &video[1..],
        transport,
        &["a=mid:video", "a=rtpmap:96 H264/90000", H264_FMT],
        |line| {
            matches!(
                line,
                "a=rtcp-fb:96 nack" | "a=rtcp-fb:96 nack pli" | "a=rtcp-fb:96 goog-remb"
            )
        },
    )?;
    for prefix in ["a=ice-ufrag:", "a=ice-pwd:", "a=setup:"] {
        let value =
            unique_attr(audio, prefix).ok_or("missing or repeated bundled transport attribute")?;
        if unique_attr(&video[1..], prefix) != Some(value) {
            return Err("bundled audio and video do not share transport parameters".into());
        }
    }
    Ok(candidate_port)
}

fn validate_session(lines: &[&str]) -> Result<(), String> {
    let origin = unique_attr(lines, "o=").ok_or("missing or repeated SDP origin")?;
    let fields: Vec<_> = origin.split(' ').collect();
    let [_, _, _, "IN", "IP4", address] = fields.as_slice() else {
        return Err("SDP origin must be IPv4".into());
    };
    let address = address
        .parse::<Ipv4Addr>()
        .map_err(|_| "SDP origin must be IPv4")?;
    if address != Ipv4Addr::LOCALHOST {
        return Err("unexpected SDP origin".into());
    }
    if unique_attr(lines, "a=group:BUNDLE ") != Some("audio video")
        || unique_attr(lines, "a=fingerprint:sha-256 ").is_none()
        || lines.iter().any(|&line| {
            !matches!(
                line,
                "v=0"
                    | "s=-"
                    | "t=0 0"
                    | "a=group:BUNDLE audio video"
                    | "a=group:LS audio video"
                    | "a=msid-semantic:WMS *"
                    | "a=ice-options:ice2"
            ) && !line.starts_with("o=")
                && !line.starts_with("a=fingerprint:sha-256 ")
        })
    {
        return Err("unsupported bundled SDP session".into());
    }
    Ok(())
}

fn media_port(header: &str, kind: &str, codec: &str) -> Option<u16> {
    let fields: Vec<_> = header.split(' ').collect();
    match fields.as_slice() {
        [actual_kind, value, "UDP/TLS/RTP/SAVPF", actual_codec]
            if *actual_kind == kind && *actual_codec == codec =>
        {
            port(value)
        }
        _ => None,
    }
}

fn candidate_endpoint(candidate: &str) -> Option<(Ipv4Addr, u16)> {
    let fields: Vec<_> = candidate.strip_prefix("a=candidate:")?.split(' ').collect();
    match fields.as_slice() {
        [
            foundation,
            "1",
            "UDP",
            priority,
            address,
            value,
            "typ",
            "host",
        ] if !foundation.is_empty() && priority.parse::<u32>().is_ok() => {
            Some((address.parse().ok()?, port(value)?))
        }
        _ => None,
    }
}

fn unique_attr<'a>(lines: &[&'a str], prefix: &str) -> Option<&'a str> {
    let mut values = lines.iter().filter_map(|line| line.strip_prefix(prefix));
    let value = values.next()?;
    (!value.is_empty() && values.next().is_none()).then_some(value)
}

fn validate_track(
    lines: &[&str],
    transport: Ipv4Addr,
    required: &[&str],
    extra: impl Fn(&str) -> bool,
) -> Result<(), String> {
    let connection = format!("c=IN IP4 {transport}");
    let common = [connection.as_str(), "a=rtcp-mux", "a=sendrecv"];
    let prefixes = ["a=ssrc:", "a=msid:", "a=ice-ufrag:", "a=ice-pwd:"];
    if common
        .iter()
        .chain(required)
        .any(|need| lines.iter().filter(|line| *line == need).count() != 1)
        || lines.iter().any(|&line| {
            !common.contains(&line)
                && !required.contains(&line)
                && !extra(line)
                && !matches!(
                    line,
                    "a=setup:active" | "a=setup:passive" | "a=setup:actpass"
                )
                && !prefixes.iter().any(|prefix| line.starts_with(prefix))
        })
    {
        return Err(
            "SDP needs one bidirectional Opus and one bidirectional H264 track on the transport address".into(),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests;
