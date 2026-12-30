mod devices;
#[path = "../media/mod.rs"]
mod media;
mod signaling;

use base64::{Engine, engine::general_purpose::STANDARD};
use devices::{Audio, Camera};
use serde_json::{Value, json};
use signaling::{Link, Room, Server, Signal};
use std::io::Cursor;
use std::time::{Duration, Instant};
use unikit_bridge::prelude::*;

type Outcome<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct PeerRequest {
    operation: String,
    port: u32,
    room: String,
    name: String,
}

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct PeerResponse {
    json: String,
}

fn describe(room: &Room) -> Value {
    json!({"ip":"127.0.0.1", "port":room.port, "roomId":room.room_id, "deviceName":room.device_name,
        "serviceName": format!("UniKit-{}",room.port)})
}

#[derive(Default, PartialEq, Eq)]
enum Phase {
    #[default]
    Idle,
    Ringing,
    Incoming,
    Offering,
    Negotiating,
    Active,
}

#[derive(Default)]
struct Session {
    server: Option<Server>,
    link: Option<Link>,
    phase: Phase,
    deadline: Option<Instant>,
    peer: Option<media::Peer>,
    camera: Option<Camera>,
    audio: Option<Audio>,
    next_video: Option<Instant>,
    local: Option<Vec<u8>>,
    remote: Option<Vec<u8>>,
    muted: bool,
    hidden: bool,
    preview: bool,
    audio_frames: u64,
    video_frames: u64,
}

impl Session {
    fn reset(&mut self) {
        *self = Self {
            server: self.server.take(),
            link: self.link.take(),
            ..Self::default()
        };
    }

    fn send(&mut self, signal: Signal) -> Outcome<()> {
        self.link
            .as_mut()
            .filter(|l| l.established)
            .ok_or("Not connected")?
            .send(signal)?;
        Ok(())
    }

    fn activate(&mut self) -> Outcome<()> {
        let (local, remote) = signaling::endpoints()?;
        let peer = if local.is_loopback() {
            media::Peer::new()?
        } else {
            media::Peer::paired(local, remote)?
        };
        let audio = Audio::open(self.server.is_some())?;
        if self.camera.is_none() {
            self.camera = Some(Camera::open()?);
        }
        self.peer = Some(peer);
        self.audio = Some(audio);
        self.deadline = Some(Instant::now() + Duration::from_secs(10));
        Ok(())
    }

    fn handle(&mut self, signal: Signal, events: &mut Vec<Value>) -> Outcome<()> {
        match signal {
            Signal::Hello(..) | Signal::Welcome => events.push(json!([
                "connected",
                describe(&self.link.as_ref().unwrap().room)
            ])),
            Signal::Invite if self.phase == Phase::Idle => {
                self.phase = Phase::Incoming;
                events.push(json!(["incoming"]));
            }
            Signal::Offer(offer) if self.phase == Phase::Ringing => {
                self.activate()?;
                let answer = self.peer.as_mut().unwrap().accept(&offer)?;
                self.send(Signal::Answer(answer))?;
                self.phase = Phase::Negotiating;
                events.push(json!(["accepted"]));
            }
            Signal::Answer(answer) if self.phase == Phase::Offering => {
                self.peer.as_mut().unwrap().answer(&answer)?;
                self.phase = Phase::Negotiating;
            }
            Signal::Reject if self.phase == Phase::Ringing => {
                self.reset();
                events.push(json!(["rejected"]));
            }
            Signal::End => {
                self.reset();
                events.push(json!(["ended"]));
            }
            Signal::Media { muted, camera } if self.peer.is_some() => {
                if !camera {
                    self.remote = None;
                }
                events.push(json!(["media",{"isMuted":muted,"isCameraEnabled":camera}]));
            }
            _ => return Err("Unexpected call signal".into()),
        }
        Ok(())
    }

    fn poll(&mut self) -> Outcome<Value> {
        let mut events = vec![];
        if let Some(server) = &self.server
            && self.link.is_none()
        {
            self.link = server.accept()?;
        }
        if let Some(link) = &mut self.link
            && let Some(signal) = link.poll()?
        {
            self.handle(signal, &mut events)?;
        }
        if self
            .deadline
            .is_some_and(|deadline| Instant::now() > deadline)
        {
            return Err("WebRTC timed out".into());
        }
        if self.phase == Phase::Negotiating && self.peer.as_ref().is_some_and(|p| p.connected()) {
            self.phase = Phase::Active;
            self.deadline = None;
            events.push(json!(["active"]));
        }
        let host = self.server.is_some();
        if let Some(camera) = &mut self.camera
            && !self.hidden
            && (self.preview || self.peer.is_some())
            && self.next_video.is_none_or(|t| t <= Instant::now())
            && let Some(rgb) = camera.read(host)?
        {
            if let Some(peer) = &mut self.peer
                && self.phase == Phase::Active
            {
                peer.send_video(&rgb)?;
            }
            self.local = Some(rgb);
            self.next_video = Some(Instant::now() + Duration::from_millis(200));
        }
        if self.phase == Phase::Active {
            let peer = self.peer.as_mut().unwrap();
            if !peer.connected() {
                return Err("WebRTC disconnected".into());
            }
            let audio = self.audio.as_mut().unwrap();
            if let Some(mut samples) = audio.capture()? {
                if self.muted {
                    samples.fill(0);
                }
                peer.send_frame(&samples)?;
            }
            if let Some(samples) = peer.receive_frame()? {
                audio.play(&samples)?;
                self.audio_frames += 1;
                if self.audio_frames == 10 && devices::mode() == Some("test") {
                    let crossings = samples.windows(2).filter(|s| s[0] < 0 && s[1] >= 0).count();
                    eprintln!(
                        "UniKit peer test: decoded Opus frame 10, positive crossings={crossings}"
                    );
                }
            }
            if let Some(rgb) = peer.receive_video()? {
                self.remote = Some(rgb);
                self.video_frames += 1;
                if self.video_frames == 1 {
                    events.push(json!(["video"]));
                }
            }
        }
        Ok(json!(events))
    }

    fn command(&mut self, input: PeerRequest) -> Outcome<Value> {
        let port = u16::try_from(input.port)?;
        match input.operation.as_str() {
            "source" => return Ok(json!(devices::mode())),
            "endpoints" => return Ok(json!(signaling::endpoints()?)),
            "code" => return Ok(json!(signaling::room_code()?)),
            "listen" if self.server.is_none() && self.link.is_none() => {
                let server = Server::start(port, &input.room, &input.name)?;
                let mut info = describe(&server.room);
                info["ip"] = json!(signaling::endpoints()?.0);
                self.server = Some(server);
                return Ok(info);
            }
            "discover" => {
                return Ok(Value::Array(
                    signaling::discover()?.iter().map(describe).collect(),
                ));
            }
            "connect" if self.server.is_none() && self.link.is_none() => {
                self.link = Some(Link::connect(port, &input.room, &input.name)?)
            }
            "close" => *self = Self::default(),
            "disconnect" => {
                self.reset();
                self.link = None;
            }
            "poll" => {
                return match self.poll() {
                    Ok(events) => Ok(events),
                    Err(error) => {
                        self.reset();
                        self.link = None;
                        Ok(json!([["disconnected", error.to_string()]]))
                    }
                };
            }
            "preview" => {
                if self.camera.is_none() {
                    self.camera = Some(Camera::open()?);
                }
                self.preview = true;
            }
            "stopPreview" => {
                self.preview = false;
                if self.peer.is_none() {
                    self.camera = None;
                    self.local = None;
                }
            }
            "invite" if self.phase == Phase::Idle && devices::mode().is_some() => {
                self.send(Signal::Invite)?;
                self.phase = Phase::Ringing;
            }
            "accept" if self.phase == Phase::Incoming => {
                self.activate()?;
                let result = self.peer.as_mut().unwrap().offer();
                if let Err(error) = result
                    .map_err(Into::into)
                    .and_then(|offer| self.send(Signal::Offer(offer)))
                {
                    self.reset();
                    self.link = None;
                    return Err(error);
                }
                self.phase = Phase::Offering;
            }
            "reject" if self.phase == Phase::Incoming => {
                self.send(Signal::Reject)?;
                self.reset();
            }
            "end" => {
                if self.phase != Phase::Idle {
                    self.send(Signal::End)?;
                }
                self.reset();
            }
            "camera" | "mic" if self.phase == Phase::Active => {
                let muted = self.muted ^ (input.operation == "mic");
                let hidden = self.hidden ^ (input.operation == "camera");
                self.send(Signal::Media {
                    muted,
                    camera: !hidden,
                })?;
                self.muted = muted;
                self.hidden = hidden;
                if hidden {
                    self.local = None;
                }
                return Ok(json!({"mic": !muted, "camera": !hidden}));
            }
            "stats" => {
                return Ok(
                    json!({"audioFrames":self.audio_frames,"videoFrames":self.video_frames}),
                );
            }
            "local" | "remote" => {
                let frame = if input.operation == "local" {
                    &self.local
                } else {
                    &self.remote
                };
                if let Some(data) = frame {
                    let mut buf = Cursor::new(Vec::new());
                    image::write_buffer_with_format(
                        &mut buf,
                        data,
                        media::WIDTH as u32,
                        media::HEIGHT as u32,
                        image::ExtendedColorType::Rgb8,
                        image::ImageFormat::Png,
                    )?;
                    return Ok(json!(format!(
                        "data:image/png;base64,{}",
                        STANDARD.encode(buf.into_inner())
                    )));
                }
            }
            _ => return Err("Invalid operation, source or peer state".into()),
        }
        Ok(Value::Null)
    }
}

thread_local! { static SESSION: std::cell::RefCell<Session> = std::cell::RefCell::default(); }

#[command]
pub fn linux_peer(input: PeerRequest) -> Result<PeerResponse> {
    let value = SESSION
        .with_borrow_mut(|session| session.command(input))
        .map_err(|e| UnikitError::internal(e.to_string()))?;
    Ok(PeerResponse {
        json: value.to_string(),
    })
}

pub fn register_commands(builder: PackageBuilder) -> PackageBuilder {
    register!(builder, linux_peer)
}
