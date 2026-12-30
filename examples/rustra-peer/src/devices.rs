use crate::media::{FRAME_SAMPLES, HEIGHT, SAMPLE_RATE, WIDTH};
use alsa::{
    Direction, PCM, ValueOr,
    pcm::{Access, Format, HwParams},
};
use std::fs::{File, OpenOptions};
use std::io::Read;
use std::os::unix::fs::{FileTypeExt, OpenOptionsExt};
use std::path::PathBuf;

const BYTES: usize = WIDTH * HEIGHT * 3;

pub fn mode() -> Option<&'static str> {
    match std::env::var("UNIKIT_PEER_SOURCE").as_deref() {
        Ok("test") => Some("test"),
        Ok("alsa-rgb") => Some("alsa-rgb"),
        _ => None,
    }
}

fn pcm(direction: Direction) -> alsa::Result<PCM> {
    let pcm = PCM::new("default", direction, true)?;
    {
        let params = HwParams::any(&pcm)?;
        params.set_access(Access::RWInterleaved)?;
        params.set_format(Format::s16())?;
        params.set_channels(1)?;
        params.set_rate(SAMPLE_RATE, ValueOr::Nearest)?;
        params.set_period_size_near(FRAME_SAMPLES as i64, ValueOr::Nearest)?;
        params.set_buffer_size_near(6 * FRAME_SAMPLES as i64)?;
        pcm.hw_params(&params)?;
    }
    if direction == Direction::Capture {
        pcm.start()?;
    }
    Ok(pcm)
}

pub struct Audio {
    endpoints: Option<(PCM, PCM)>,
    pending: Vec<i16>,
    received: Vec<i16>,
    frequency: f32,
}

impl Audio {
    pub fn open(host: bool) -> Result<Self, String> {
        let endpoints = match mode() {
            Some("test") => None,
            Some("alsa-rgb") => Some((
                pcm(Direction::Capture).map_err(|e| e.to_string())?,
                pcm(Direction::Playback).map_err(|e| e.to_string())?,
            )),
            _ => return Err("No media source selected".into()),
        };
        Ok(Self {
            endpoints,
            pending: vec![],
            received: vec![],
            frequency: if host { 500.0 } else { 1000.0 },
        })
    }

    pub fn capture(&mut self) -> alsa::Result<Option<Vec<i16>>> {
        let Some((input, _)) = &self.endpoints else {
            return Ok(Some(
                (0..FRAME_SAMPLES)
                    .map(|i| {
                        (12000.0
                            * (std::f32::consts::TAU * self.frequency * i as f32
                                / SAMPLE_RATE as f32)
                                .sin()) as i16
                    })
                    .collect(),
            ));
        };
        let mut buf = [0; FRAME_SAMPLES];
        match input.io_i16()?.readi(&mut buf[self.pending.len()..]) {
            Ok(n) => self
                .pending
                .extend_from_slice(&buf[self.pending.len()..][..n]),
            Err(e) if e.errno() == rustix::io::Errno::AGAIN.raw_os_error() => return Ok(None),
            Err(e) => {
                input.try_recover(e, true)?;
                input.start()?;
                self.pending.clear();
            }
        }
        Ok((self.pending.len() == FRAME_SAMPLES).then(|| std::mem::take(&mut self.pending)))
    }

    pub fn play(&mut self, samples: &[i16]) -> alsa::Result<()> {
        if let Some((_, output)) = &self.endpoints {
            if self.received.len() >= FRAME_SAMPLES * 4 {
                self.received.clear();
            }
            self.received.extend_from_slice(samples);
            match output.io_i16()?.writei(&self.received) {
                Ok(n) => {
                    self.received.drain(..n);
                }
                Err(e) if e.errno() == rustix::io::Errno::AGAIN.raw_os_error() => (),
                Err(e) => output.try_recover(e, true)?,
            }
        }
        Ok(())
    }
}

#[test]
#[ignore = "run with test/clay/peer-devices.py in an isolated ALSA environment"]
fn isolated_devices() {
    use std::io::Write;
    let root = PathBuf::from(std::env::var_os("UNIKIT_ENGINE_APP_DATA").unwrap());
    assert_eq!(
        std::env::var_os("ALSA_CONFIG_PATH").unwrap(),
        root.join("alsa.conf")
    );
    assert_eq!(mode(), Some("alsa-rgb"));
    let mut audio = Audio::open(true).unwrap();
    let expected: Vec<i16> = (0..FRAME_SAMPLES as i16).map(|n| n - 480).collect();
    assert_eq!(audio.capture().unwrap().unwrap(), expected);
    audio.play(&expected).unwrap();
    drop(audio);
    assert_eq!(
        std::fs::read(root.join("out.raw")).unwrap(),
        std::fs::read(root.join("in.raw")).unwrap()
    );
    let mut camera = Camera::open().unwrap();
    let mut writer = OpenOptions::new()
        .write(true)
        .open(root.join("camera.rgb"))
        .unwrap();
    let expected = [30, 181, 62].repeat(WIDTH * HEIGHT);
    for chunk in expected.chunks(1024) {
        writer.write_all(chunk).unwrap();
        if chunk.len() == 1024 {
            assert!(camera.read(false).unwrap().is_none());
        }
    }
    assert_eq!(camera.read(false).unwrap().unwrap(), expected);
}

pub struct Camera {
    pipe: Option<File>,
    pending: Vec<u8>,
    frame: u8,
}

impl Camera {
    pub fn open() -> Result<Self, String> {
        let pipe = match mode() {
            Some("test") => None,
            Some("alsa-rgb") => {
                let path = PathBuf::from(
                    std::env::var_os("UNIKIT_ENGINE_APP_DATA").ok_or("No app data directory")?,
                )
                .join("camera.rgb");
                let flags = rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::NONBLOCK;
                let file = OpenOptions::new()
                    .read(true)
                    .custom_flags(flags.bits() as i32)
                    .open(path)
                    .map_err(|e| e.to_string())?;
                if !file
                    .metadata()
                    .map_err(|e| e.to_string())?
                    .file_type()
                    .is_fifo()
                {
                    return Err("camera.rgb must be a FIFO".into());
                }
                Some(file)
            }
            _ => return Err("No media source selected".into()),
        };
        Ok(Self {
            pipe,
            pending: vec![],
            frame: 0,
        })
    }

    pub fn read(&mut self, host: bool) -> std::io::Result<Option<Vec<u8>>> {
        if let Some(pipe) = &mut self.pipe {
            let mut buf = [0; 8192];
            while self.pending.len() < BYTES {
                let capacity = buf.len().min(BYTES - self.pending.len());
                match pipe.read(&mut buf[..capacity]) {
                    Ok(0) => {
                        self.pending.clear();
                        return Ok(None);
                    }
                    Ok(n) => self.pending.extend_from_slice(&buf[..n]),
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => return Ok(None),
                    Err(e) => return Err(e),
                }
            }
            return Ok(Some(std::mem::take(&mut self.pending)));
        }
        self.frame = self.frame.wrapping_add(1);
        let mut pixels = if host { [32u8, 190, 70] } else { [200, 48, 65] }.repeat(WIDTH * HEIGHT);
        let row = self.frame as usize % HEIGHT * WIDTH * 3;
        pixels[row..row + WIDTH * 3].fill(255);
        Ok(Some(pixels))
    }
}
