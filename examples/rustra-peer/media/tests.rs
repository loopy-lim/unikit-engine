use super::*;
use std::{
    thread,
    time::{Duration, Instant},
};

fn wait_for<T>(mut ready: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(result) = ready() {
            return result;
        }
        assert!(Instant::now() < deadline, "loopback operation timed out");
        thread::sleep(Duration::from_millis(5));
    }
}

fn tone(samples: &[i16], frequency: f32) -> f32 {
    let step = std::f32::consts::TAU * frequency / SAMPLE_RATE as f32;
    let (sin, cos) = samples
        .iter()
        .enumerate()
        .fold((0.0, 0.0), |(sin, cos), (i, &sample)| {
            let (s, c) = (step * i as f32).sin_cos();
            (sin + s * sample as f32, cos + c * sample as f32)
        });
    2.0 * sin.hypot(cos) / samples.len() as f32
}

const COLORS: [[u8; 3]; 4] = [[220, 40, 35], [35, 210, 55], [30, 60, 220], [220, 200, 35]];

fn pattern(shift: usize) -> Vec<u8> {
    let mut pixels = Vec::with_capacity(RGB_BYTES);
    for y in 0..HEIGHT {
        for x in 0..WIDTH {
            let quadrant = usize::from(x >= WIDTH / 2) + 2 * usize::from(y >= HEIGHT / 2);
            let texture = (((13 * x) ^ (29 * y) ^ (x * y)) % 25) as u8;
            pixels
                .extend(COLORS[(quadrant + shift) % COLORS.len()].map(|channel| channel + texture));
        }
    }
    pixels
}

fn check_pixels(decoded: &[u8], expected: &[u8]) {
    assert_eq!(decoded.len(), RGB_BYTES);
    for y in [HEIGHT / 4, 3 * HEIGHT / 4] {
        for x in [WIDTH / 4, 3 * WIDTH / 4] {
            let mut channel_error = [0u32; 3];
            for dy in 0..8 {
                for dx in 0..8 {
                    let start = ((y + dy) * WIDTH + x + dx) * 3;
                    for (channel, error) in channel_error.iter_mut().enumerate() {
                        *error +=
                            u32::from(decoded[start + channel].abs_diff(expected[start + channel]));
                    }
                }
            }
            assert!(
                channel_error.iter().all(|&e| e < 64 * 24),
                "decoded RGB mismatch in patch ({x}, {y}): {channel_error:?}"
            );
        }
    }
}

#[test]
#[ignore = "run via test/clay/peer-netns.sh"]
fn isolated_pair() {
    use crate::signaling::{Link, Server, Signal, endpoints};
    let (local, remote) = endpoints().unwrap();
    let host = local < remote;
    let server = host.then(|| Server::start(8888, "ABC-234", "Host").unwrap());
    let sync =
        std::path::PathBuf::from(std::env::var_os("UNIKIT_TEST_SYNC").unwrap()).join("ready");
    let mut link = if let Some(server) = &server {
        std::fs::File::create_new(sync).unwrap();
        wait_for(|| server.accept().unwrap())
    } else {
        wait_for(|| sync.exists().then_some(()));
        Link::connect(8888, "ABC-234", "Client").unwrap()
    };
    wait_for(|| link.poll().unwrap());
    assert!(link.established);
    let mut peer = Peer::paired(local, remote).unwrap();
    if host {
        link.send(Signal::Offer(peer.offer().unwrap())).unwrap();
        let Signal::Answer(sdp) = wait_for(|| link.poll().unwrap()) else {
            panic!()
        };
        peer.answer(&sdp).unwrap();
    } else {
        let Signal::Offer(sdp) = wait_for(|| link.poll().unwrap()) else {
            panic!()
        };
        assert!(
            peer.accept(&sdp.replace(&remote.to_string(), "100.64.0.3"))
                .is_err()
        );
        link.send(Signal::Answer(peer.accept(&sdp).unwrap()))
            .unwrap();
    }
    wait_for(|| peer.connected().then_some(()));
    link.send(Signal::Invite).unwrap();
    assert!(matches!(
        wait_for(|| {
            peer.connected();
            link.poll().unwrap()
        }),
        Signal::Invite
    ));
    peer.send_test_frame().unwrap();
    peer.send_video(&pattern(usize::from(host))).unwrap();
    assert_eq!(
        wait_for(|| {
            peer.connected();
            peer.receive_frame().unwrap()
        })
        .len(),
        FRAME_SAMPLES
    );
    check_pixels(
        &wait_for(|| {
            peer.connected();
            peer.receive_video().unwrap()
        }),
        &pattern(usize::from(!host)),
    );
    link.send(Signal::End).unwrap();
    assert!(matches!(wait_for(|| link.poll().unwrap()), Signal::End));
}

#[test]
fn two_peers_exchange_opus_and_h264_in_both_directions() {
    let mut caller = Peer::new().unwrap();
    let mut callee = Peer::new().unwrap();
    assert!(!caller.connected());
    assert!(caller.send_test_frame().is_err());
    let offer = caller.offer().unwrap();
    assert!(offer.contains("a=end-of-candidates"));
    assert!(!offer.contains("trickle"));
    assert!(offer.contains("127.0.0.1"));
    let candidate = offer
        .lines()
        .find(|line| line.starts_with("a=candidate:"))
        .unwrap();
    let external = offer.replace(candidate, &candidate.replace("127.0.0.1", "192.0.2.1"));
    assert!(callee.accept(&external).is_err());
    assert!(
        callee
            .accept(&offer.replace("a=end-of-candidates\r\n", ""))
            .is_err()
    );
    let forged_video = format!("{offer}{candidate}\r\n");
    assert!(callee.accept(&forged_video).is_err());
    let split = offer.find("m=video").unwrap();
    let audio_only = &offer[..split];
    assert!(callee.accept(audio_only).is_err());
    let answer = callee.accept(&offer).unwrap();
    assert!(answer.contains("a=end-of-candidates"));
    assert!(!answer.contains("trickle"));
    assert!(answer.contains("127.0.0.1"));
    caller.answer(&answer).unwrap();
    exchange(caller, callee);
}

fn exchange(mut caller: Peer, mut callee: Peer) {
    wait_for(|| (caller.connected() && callee.connected()).then_some(()));
    assert!(caller.receive_frame().unwrap().is_none());
    assert!(callee.receive_test_frame().unwrap().is_none());
    assert!(callee.send_frame(&[0; FRAME_SAMPLES - 1]).is_err());
    assert!(caller.receive_video().unwrap().is_none());
    assert!(callee.receive_video().unwrap().is_none());
    assert!(callee.send_video(&[0; 3]).is_err());

    let reverse: [i16; FRAME_SAMPLES] = std::array::from_fn(|i| {
        (10_000.0 * (std::f32::consts::TAU * 500.0 * i as f32 / SAMPLE_RATE as f32).sin()) as i16
    });
    for index in 0..3 {
        let next = Instant::now() + Duration::from_millis(200);
        let forward_image = pattern(index);
        let reverse_image = pattern(index + 2);
        caller.send_video(&forward_image).unwrap();
        callee.send_video(&reverse_image).unwrap();
        caller.send_test_frame().unwrap();
        callee.send_frame(&reverse).unwrap();
        let at_callee = wait_for(|| callee.receive_test_frame().unwrap());
        let at_caller = wait_for(|| caller.receive_frame().unwrap());
        assert_eq!(at_callee.len(), FRAME_SAMPLES);
        assert_eq!(at_caller.len(), FRAME_SAMPLES);
        let forward = tone(&at_callee, 1000.0);
        let backward = tone(&at_caller, 500.0);
        assert!(forward > 2000.0 && forward > 4.0 * tone(&at_callee, 500.0));
        assert!(backward > 2000.0 && backward > 4.0 * tone(&at_caller, 1000.0));
        check_pixels(
            &wait_for(|| callee.receive_video().unwrap()),
            &forward_image,
        );
        check_pixels(
            &wait_for(|| caller.receive_video().unwrap()),
            &reverse_image,
        );
        thread::sleep(next.saturating_duration_since(Instant::now()));
    }
}

#[test]
fn validates_negotiation_order_and_can_drop_an_unanswered_offer() {
    let mut peer = Peer::new().unwrap();
    assert!(peer.answer("").is_err());
    assert!(peer.accept("garbage").is_err());
    let offer = peer.offer().unwrap();
    assert!(!peer.connected());
    assert!(peer.offer().is_err());
    assert!(peer.accept(&offer).is_err());
    drop(peer);
}
