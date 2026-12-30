use super::*;
use crate::Rect;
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

extern "C" fn layer(root: i32, pixels: *const u32, width: usize, height: usize) {
    if root == 11 && (width, height) == (160, 120) {
        let data = unsafe { std::slice::from_raw_parts(pixels, width * height) };
        if data[0] == 0xffffffff && data[40 * width + 55] == 0xff0b1e50 {
            PIXEL.store(data[40 * width + 40], Ordering::Relaxed);
        }
    }
}

fn wait(ticket: u64, rgb: u32, as_layer: bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while PIXEL.load(Ordering::Relaxed) != rgb {
        assert!(
            Instant::now() < deadline,
            "missing pixel {rgb:#x}, last {:#x}",
            PIXEL.load(Ordering::Relaxed)
        );
        assert!(if as_layer {
            unikit_desktop_tick_layer(ticket, layer)
        } else {
            unikit_desktop_tick(ticket, receive)
        });
        std::thread::sleep(Duration::from_millis(4));
    }
}

#[test]
fn native_layer_rounds_outward_and_clips_at_pixel_edges() {
    let frame = sdk::Frame {
        width: 6,
        height: 4,
        pixels: vec![0x112233; 24],
    };
    let native = [
        Coverage::Native(Rect {
            left: 0.9,
            top: -1.,
            right: 1.9,
            bottom: 0.8,
        }),
        Coverage::Native(Rect {
            left: 2.,
            top: 1.5,
            right: 90.,
            bottom: 90.,
        }),
        Coverage::Opaque(Rect {
            left: 0.5,
            top: 0.,
            right: 1.5,
            bottom: 0.5,
        }),
    ];
    let result = masked(frame, &native, 2.);
    let solid = 0xff112233;
    assert_eq!(
        result.pixels,
        [
            [solid, solid, solid, 0, solid, solid],
            [solid, 0, 0, 0, solid, solid],
            [solid; 6],
            [solid, solid, solid, solid, 0, 0],
        ]
        .concat()
    );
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
        struct End(u64);
        impl Drop for End {
            fn drop(&mut self) {
                unikit_desktop_end(self.0);
            }
        }
        let _end = End(ticket);
        assert_ne!(ticket, 0);
        assert_ne!(ticket, old);
        assert_eq!(unikit_desktop_begin(owner, 11), 0);
        assert!(!unikit_desktop_tick(old, receive));
        wait(ticket, 0xf01e50, false);
        view.op = UPDATE;
        view.background = 0x0a1e50ff;
        assert!(unsafe { unikit_desktop_mount(owner, 11, &view, 1) });
        wait(ticket, 0x0a1e50, false);
        if single_frame {
            for _ in 0..3 {
                assert!(unikit_desktop_tick(ticket, receive));
                assert!(EVENTS.lock().unwrap().is_none());
            }
        }
        view.background = 0x0b1e50ff;
        view.clip = 1;
        view.offset_y = 30.;
        let mut widget = Change {
            op: INSERT,
            kind: 0,
            tag: 3,
            parent: 2,
            x: 20.,
            y: 45.,
            width: 20.,
            height: 15.,
            ..Default::default()
        };
        let batch = [
            view,
            Change {
                op: CREATE,
                ..widget
            },
            widget,
        ];
        assert!(unsafe { unikit_desktop_mount(owner, 11, batch.as_ptr(), batch.len()) });
        wait(ticket, 0, true);
        let mut sibling = Change {
            tag: 5,
            kind: 1,
            index: 1,
            x: 55.,
            width: 10.,
            opacity: 1.,
            background: 0xff3366ff,
            ..widget
        };
        let batch = [
            Change {
                op: CREATE,
                ..sibling
            },
            sibling,
        ];
        assert!(unsafe { unikit_desktop_mount(owner, 11, batch.as_ptr(), batch.len()) });
        sibling.op = UPDATE;
        PIXEL.store(u32::MAX, Ordering::Relaxed);
        let deadline = Instant::now() + Duration::from_secs(3);
        let mut step = 0;
        while PIXEL.load(Ordering::Relaxed) != 0 {
            assert!(
                Instant::now() < deadline,
                "continuous mounts starved the layer"
            );
            view.width = 90. + (step % 20) as f32;
            sibling.x = 55. + (step % 10) as f32;
            step += 1;
            let batch = [view, sibling];
            assert!(unsafe { unikit_desktop_mount(owner, 11, batch.as_ptr(), batch.len()) });
            assert!(unikit_desktop_tick_layer(ticket, layer));
            std::thread::sleep(Duration::from_millis(4));
        }
        let front = Change {
            tag: 4,
            kind: 1,
            opacity: 1.,
            background: 0x994488ff,
            index: 1,
            ..widget
        };
        let batch = [
            Change {
                op: CREATE,
                ..front
            },
            front,
        ];
        assert!(unsafe { unikit_desktop_mount(owner, 11, batch.as_ptr(), batch.len()) });
        ACTIVE.with(|slot| {
            let active = slot.borrow();
            let renderer = active.as_ref().unwrap();
            assert!(!renderer.attached(Some([160., 120., 1.])));
        });
        wait(ticket, 0xff994488, true);
        let hide = Change {
            op: UPDATE,
            y: 0.,
            ..front
        };
        assert!(unsafe { unikit_desktop_mount(owner, 11, &hide, 1) });
        wait(ticket, 0, true);
        widget.op = UPDATE;
        widget.y = 0.;
        assert!(unsafe { unikit_desktop_mount(owner, 11, &widget, 1) });
        ACTIVE.with(|slot| {
            let active = slot.borrow();
            let renderer = active.as_ref().unwrap();
            assert!(!renderer.attached(Some([160., 120., 1.])));
        });
        wait(ticket, 0xff0b1e50, true);
        unikit_desktop_viewport(owner, 11, 160., 120., 2.);
        ACTIVE.with(|slot| {
            assert!(
                !slot
                    .borrow()
                    .as_ref()
                    .unwrap()
                    .attached(Some([160., 120., 1.]))
            )
        });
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
