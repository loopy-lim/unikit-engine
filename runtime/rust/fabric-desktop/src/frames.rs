use super::*;
use crate::{
    CREATE, Change, INSERT, UPDATE, unikit_desktop_attach, unikit_desktop_detach,
    unikit_desktop_mount, unikit_desktop_release,
};
use std::sync::atomic::AtomicU32;
use std::time::Duration;

static PIXEL: AtomicU32 = AtomicU32::new(u32::MAX);

extern "C" fn receive(root: i32, pixels: *const u32, width: usize, height: usize) {
    if root == 11 && (width, height) == (160, 120) {
        let data = unsafe { std::slice::from_raw_parts(pixels, width * height) };
        if data[0] == 0xffffff {
            PIXEL.store(data[40 * width + 40], Ordering::Relaxed);
        }
    }
}

fn wait(ticket: u64, rgb: u32) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while PIXEL.load(Ordering::Relaxed) != rgb {
        assert!(
            Instant::now() < deadline,
            "missing pixel {rgb:#x}, last {:#x}",
            PIXEL.load(Ordering::Relaxed)
        );
        assert!(unikit_desktop_tick(ticket, receive));
        std::thread::sleep(Duration::from_millis(4));
    }
}

#[test]
#[ignore = "requires UNIKIT_CLAY_LIBRARY, UNIKIT_CLAY_ICU and a display"]
fn mounted_frames() {
    let manager = 1u8;
    let owner = (&raw const manager).cast();
    let mut old = 0;
    for (single_frame, detach) in [(false, true), (false, false), (true, true), (true, false)] {
        unikit_desktop_attach(owner, 11);
        unikit_desktop_viewport(owner, 11, f32::NAN, 120., 1.);
        assert_eq!(unikit_desktop_begin(owner, 11), 0);
        unikit_desktop_viewport(owner, 11, 160., 120., 1.);
        let mut view = Change {
            op: INSERT,
            kind: 1,
            tag: 2,
            parent: 11,
            x: 10.,
            y: 20.,
            width: 100.,
            height: 80.,
            opacity: 1.,
            background: 0xf01e50ff,
            ..Default::default()
        };
        let batch = [Change { op: CREATE, ..view }, view];
        assert!(unsafe { unikit_desktop_mount(owner, 11, batch.as_ptr(), batch.len()) });
        let ticket = begin(owner, 11, single_frame);
        assert_ne!(ticket, 0);
        assert_ne!(ticket, old);
        assert_eq!(unikit_desktop_begin(owner, 11), 0);
        assert!(!unikit_desktop_tick(old, receive));
        wait(ticket, 0xf01e50);
        view.op = UPDATE;
        view.background = 0x0a1e50ff;
        assert!(unsafe { unikit_desktop_mount(owner, 11, &view, 1) });
        wait(ticket, 0x0a1e50);
        if single_frame {
            for _ in 0..3 {
                assert!(unikit_desktop_tick(ticket, receive));
                assert!(EVENTS.lock().unwrap().is_none());
            }
        }
        if detach {
            unikit_desktop_detach(owner, 11);
        } else {
            let key = owner as usize;
            std::thread::spawn(move || unikit_desktop_release(key as *const c_void))
                .join()
                .unwrap();
        }
        assert!(!unikit_desktop_tick(ticket, receive));
        old = ticket;
    }
}
