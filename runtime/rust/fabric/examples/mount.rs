#[path = "../../clay/src/sdk.rs"]
mod sdk;

use serde_json::Value;
use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::io::BufRead;
use std::sync::{OnceLock, mpsc};
use std::time::{Duration, Instant};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const LIMIT: usize = 8 * 1024 * 1024;
static EVENTS: OnceLock<mpsc::Sender<Event>> = OnceLock::new();

enum Event {
    Task(Instant, sdk::Task),
    Frame,
    Output(Value),
    Failure(String),
}

fn dispatch(event: Event) {
    if let Some(tx) = EVENTS.get() {
        let _ = tx.send(event);
    }
}

fn main() -> Result<()> {
    let (tx, rx) = mpsc::channel();
    EVENTS.set(tx).unwrap();
    let mut tasks = BinaryHeap::new();
    let mut view = sdk::View::new(160., 120., 1.)?;
    view.resize(160., 120., 1.);
    let mut input = std::io::stdin().lock().lines();
    for (expected, outside) in [
        (0xf01e50, 0xf01e50),
        (0x0a1e50, 0x0a1e50),
        (0xffffff, 0xffffff),
        (0x141e50, 0xffffff),
        (0x5a1e50, 0xffffff),
    ] {
        let message: Value = serde_json::from_str(&input.next().ok_or("Missing mount")??)?;
        assert_eq!(message["type"], "commit");
        assert!(message.get("revision").is_none());
        view.submit(&message)?;
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut sampled = None;
        loop {
            let now = Instant::now();
            if now >= deadline {
                return Err(format!(
                    "Missing Clay pixel {expected:#x}; got {sampled:x?} for {message}"
                )
                .into());
            }
            let mut wake = deadline;
            if let Some(&Reverse((due, task))) = tasks.peek() {
                if due <= now {
                    tasks.pop();
                    view.run(task);
                    continue;
                }
                wake = wake.min(due);
            }
            match rx.recv_timeout(wake - now) {
                Ok(Event::Task(due, task)) => tasks.push(Reverse((due, task))),
                Ok(Event::Failure(error)) => return Err(error.into()),
                Ok(Event::Output(msg)) => {
                    return Err(format!("Unexpected Clay output {msg}").into());
                }
                Ok(Event::Frame) => {
                    if let Some(frame) = sdk::take_frame()
                        && (frame.width, frame.height) == (160, 120)
                    {
                        let pixel = |x: usize, y: usize| frame.pixels[y * frame.width + x];
                        sampled = Some([pixel(40, 40), pixel(5, 5), pixel(40, 70), pixel(90, 40)]);
                        if sampled != Some([expected, 0xffffff, outside, outside]) {
                            continue;
                        }
                        println!("Clay pixel {expected:#08x}");
                        break;
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => (),
                Err(e) => return Err(e.into()),
            }
        }
    }
    Ok(())
}
