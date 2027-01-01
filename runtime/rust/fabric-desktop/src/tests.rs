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

fn scene(owner: *const c_void, root: i32) -> (Value, Vec<Coverage>) {
    let mut native = Vec::new();
    let surfaces = SURFACES.lock().unwrap();
    let tree = surfaces
        .get(&(owner as usize, root))
        .unwrap()
        .scene(root, &mut native)
        .unwrap();
    (tree, native)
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

#[test]
fn transparent_sibling_does_not_blank_layer_and_stays_updatable() {
    let manager = 0_u8;
    let owner = (&raw const manager).cast();
    unikit_desktop_attach(owner, 11);
    let bg = Change {
        width: 858.,
        height: 1043.,
        background: 0x112233ff,
        ..change(INSERT, 2, 11, 0)
    };
    let overlay = Change {
        kind: 3,
        width: 858.,
        height: 1043.,
        opacity: 0.,
        ..change(INSERT, 3, 11, 1)
    };
    let batch = [
        change(CREATE, 2, 0, -1),
        bg,
        change(CREATE, 3, 0, -1),
        overlay,
    ];
    assert!(unsafe { unikit_desktop_mount(owner, 11, batch.as_ptr(), batch.len()) });
    let (tree, native) = scene(owner, 11);
    assert!(native.is_empty());
    assert_eq!(tree["tree"].as_array().unwrap().len(), 1);
    assert!(
        tree["tree"][0]["style"]
            .as_str()
            .unwrap()
            .contains("rgba(17,34,51,1.0000)")
    );
    let update = Change {
        op: UPDATE,
        width: 900.,
        ..overlay
    };
    assert!(unsafe { unikit_desktop_mount(owner, 11, &update, 1) });
    let remove = [change(REMOVE, 3, 11, 1), change(DELETE, 3, 0, -1)];
    assert!(unsafe { unikit_desktop_mount(owner, 11, remove.as_ptr(), remove.len()) });
    let (after, native) = scene(owner, 11);
    assert!(native.is_empty());
    assert_eq!(after["tree"].as_array().unwrap().len(), 1);
    unikit_desktop_detach(owner, 11);
}

#[test]
fn transparent_container_flattens_children_into_parent() {
    let manager = 0_u8;
    let owner = (&raw const manager).cast();
    unikit_desktop_attach(owner, 11);
    let batch = [
        change(CREATE, 2, 0, -1),
        Change {
            x: 5.,
            y: 10.,
            width: 200.,
            height: 200.,
            background: 0x111111ff,
            ..change(INSERT, 2, 11, 0)
        },
        change(CREATE, 3, 0, -1),
        Change {
            kind: 3,
            x: 10.,
            y: 20.,
            width: 100.,
            height: 100.,
            ..change(INSERT, 3, 2, 0)
        },
        change(CREATE, 4, 0, -1),
        Change {
            x: 3.,
            y: 4.,
            width: 30.,
            height: 20.,
            background: 0x222222ff,
            ..change(INSERT, 4, 3, 0)
        },
    ];
    assert!(unsafe { unikit_desktop_mount(owner, 11, batch.as_ptr(), batch.len()) });
    let (tree, native) = scene(owner, 11);
    assert!(native.is_empty());
    assert_eq!(tree["tree"].as_array().unwrap().len(), 1);
    assert_eq!(tree["tree"][0]["children"].as_array().unwrap().len(), 1);
    assert!(
        tree["tree"][0]["children"][0]["style"]
            .as_str()
            .unwrap()
            .contains("left:13px;top:24px;width:30px;height:20px;")
    );
    unikit_desktop_detach(owner, 11);
}

#[test]
fn auto_container_draws_children_and_background_without_native_hole() {
    let manager = 0_u8;
    let owner = (&raw const manager).cast();
    unikit_desktop_attach(owner, 11);
    let batch = [
        change(CREATE, 2, 0, -1),
        Change {
            kind: 4,
            width: 858.,
            height: 1043.,
            background: 0x224466ff,
            ..change(INSERT, 2, 11, 0)
        },
        change(CREATE, 3, 0, -1),
        Change {
            x: 10.,
            y: 20.,
            width: 100.,
            height: 40.,
            background: 0xabcdefff,
            ..change(INSERT, 3, 2, 0)
        },
    ];
    assert!(unsafe { unikit_desktop_mount(owner, 11, batch.as_ptr(), batch.len()) });
    let (tree, native) = scene(owner, 11);
    assert!(native.is_empty());
    assert_eq!(tree["tree"].as_array().unwrap().len(), 1);
    assert!(
        tree["tree"][0]["style"]
            .as_str()
            .unwrap()
            .contains("background-color:rgba(34,68,102,1.0000);")
    );
    assert_eq!(tree["tree"][0]["children"].as_array().unwrap().len(), 1);
    assert!(
        tree["tree"][0]["children"][0]["style"]
            .as_str()
            .unwrap()
            .contains("left:10px;top:20px;width:100px;height:40px;")
    );
    assert_eq!(snapshot(owner, 11).unwrap(), tree);
    unikit_desktop_detach(owner, 11);
}

#[test]
fn auto_leaf_adds_native_hole_and_later_opaque_sibling_covers_it() {
    let manager = 0_u8;
    let owner = (&raw const manager).cast();
    unikit_desktop_attach(owner, 11);
    let leaf = [
        change(CREATE, 2, 0, -1),
        Change {
            kind: 4,
            x: 12.,
            y: 154.,
            width: 834.,
            height: 44.,
            background: 0xffffffff,
            ..change(INSERT, 2, 11, 0)
        },
    ];
    assert!(unsafe { unikit_desktop_mount(owner, 11, leaf.as_ptr(), leaf.len()) });
    let (tree, native) = scene(owner, 11);
    assert_eq!(tree["tree"], json!([]));
    let hole = Rect {
        left: 12.,
        top: 154.,
        right: 846.,
        bottom: 198.,
    };
    assert_eq!(native, vec![Coverage::Native(hole)]);
    let cover = [
        change(CREATE, 3, 0, -1),
        Change {
            width: 858.,
            height: 1043.,
            background: 0x102030ff,
            ..change(INSERT, 3, 11, 1)
        },
    ];
    assert!(unsafe { unikit_desktop_mount(owner, 11, cover.as_ptr(), cover.len()) });
    let (tree, native) = scene(owner, 11);
    assert_eq!(tree["tree"].as_array().unwrap().len(), 1);
    assert_eq!(
        native,
        vec![
            Coverage::Native(hole),
            Coverage::Opaque(Rect {
                left: 0.,
                top: 0.,
                right: 858.,
                bottom: 1043.,
            }),
        ]
    );
    unikit_desktop_detach(owner, 11);
}

#[test]
fn paragraph_text_flags_apply_alignment_nowrap_and_weight() {
    let manager = 1_u8;
    let owner = (&raw const manager).cast();
    unikit_desktop_attach(owner, 11);
    let text = String::from("Label");
    let label = Change {
        kind: 2,
        text: text.as_ptr(),
        length: text.len(),
        font_size: 16.,
        foreground: 0xff000000,
        clip: 2 | 8 | (7 << 6) | 32,
        ..change(INSERT, 2, 11, 0)
    };
    let batch = [change(CREATE, 2, 0, -1), label];
    assert!(unsafe { unikit_desktop_mount(owner, 11, batch.as_ptr(), batch.len()) });
    drop(text);
    let style = snapshot(owner, 11).unwrap()["tree"][0]["children"][0]["style"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(style.contains("text-align:center;"));
    assert!(style.contains("white-space:nowrap;text-overflow:clip;"));
    assert!(style.contains("font-weight:700;"));
    assert!(style.contains("font-style:italic;"));
    unikit_desktop_detach(owner, 11);
}
