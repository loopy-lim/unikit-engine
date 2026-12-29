use super::*;

fn change(op: i32, tag: i32, parent: i32, index: i32) -> Change {
    Change {
        op,
        tag,
        parent,
        index,
        kind: 1,
        opacity: 1.,
        width: 40.,
        height: 30.,
        ..Change::default()
    }
}

fn snapshot(owner: *const c_void, root: i32) -> Option<Value> {
    extern "C" fn capture(ctx: *mut c_void, bytes: *const u8, len: usize) {
        let data = unsafe { std::slice::from_raw_parts(bytes, len) };
        unsafe { *ctx.cast::<Option<Value>>() = serde_json::from_slice(data).ok() };
    }
    let mut out: Option<Value> = None;
    let received = unikit_desktop_snapshot(owner, root, (&raw mut out).cast(), capture);
    assert_eq!(received, out.is_some());
    out
}

#[test]
fn incremental_text_moves_and_native_subtrees() {
    let manager = 0_u8;
    let owner = (&raw const manager).cast();
    unikit_desktop_attach(owner, 11);
    let mount = |batch: &[Change]| {
        assert!(unsafe { unikit_desktop_mount(owner, 11, batch.as_ptr(), batch.len()) });
        snapshot(owner, 11).unwrap()
    };
    let text = String::from("서울\n\"🪟\"");
    let label = Change {
        kind: 2,
        text: text.as_ptr(),
        length: text.len(),
        font_size: 18.,
        foreground: 0x123456ff,
        ..change(INSERT, 3, 2, 0)
    };
    let first = mount(&[
        change(CREATE, 2, 0, -1),
        change(INSERT, 2, 11, 0),
        change(CREATE, 3, 0, -1),
        label,
        change(CREATE, 4, 0, -1),
        Change {
            kind: 0,
            ..change(INSERT, 4, 11, 0)
        },
        change(CREATE, 5, 0, -1),
        change(INSERT, 5, 4, 0),
    ]);
    drop(text);
    assert_eq!(first["tree"].as_array().unwrap().len(), 1);
    assert_eq!(
        snapshot(owner, 11).unwrap()["tree"][0]["children"][0]["children"][0]["children"][0]["attrs"]
            ["text"],
        "서울\n\"🪟\""
    );
    let moved = mount(&[
        change(REMOVE, 3, 2, 0),
        Change {
            x: 11.,
            ..change(INSERT, 3, 11, 1)
        },
    ]);
    assert!(
        moved["tree"][0]["style"]
            .as_str()
            .unwrap()
            .contains("left:11px")
    );
    assert_eq!(moved["tree"][1]["children"], json!([]));
    unikit_desktop_detach(owner, 11);
    assert!(snapshot(owner, 11).is_none());
}

#[test]
fn manager_release_cleans_up_surfaces_even_without_stop() {
    let owners = [1_u8, 2];
    let a = owners.as_ptr().cast();
    let b = (&raw const owners[1]).cast();
    for (owner, root) in [(a, 1), (a, 2), (a, 3), (b, 1)] {
        unikit_desktop_attach(owner, root);
    }
    unikit_desktop_detach(a, 2);
    assert!(snapshot(a, 2).is_none());
    assert!(snapshot(a, 1).is_some());
    assert!(snapshot(a, 3).is_some());
    unikit_desktop_release(a);
    for root in 1..=3 {
        assert!(snapshot(a, root).is_none());
    }
    assert!(snapshot(b, 1).is_some());
    unikit_desktop_release(b);
}

#[test]
fn bad_batch_discards_only_its_surface_until_reattach() {
    let owners = [1_u8, 2];
    let a = owners.as_ptr().cast();
    let b = (&raw const owners[1]).cast();
    for (owner, root) in [(a, 1), (a, 2), (b, 1)] {
        unikit_desktop_attach(owner, root);
    }
    let bad = [change(CREATE, 8, 0, -1), change(INSERT, 8, 1, 7)];
    assert!(!unsafe { unikit_desktop_mount(a, 1, bad.as_ptr(), bad.len()) });
    assert!(snapshot(a, 1).is_none());
    assert!(snapshot(b, 1).is_some());
    assert!(snapshot(a, 2).is_some());
    unikit_desktop_attach(a, 1);
    assert_eq!(snapshot(a, 1).unwrap(), json!({"type":"commit", "tree":[]}));
    for (owner, root) in [(a, 1), (a, 2), (b, 1)] {
        unikit_desktop_detach(owner, root);
    }
}
