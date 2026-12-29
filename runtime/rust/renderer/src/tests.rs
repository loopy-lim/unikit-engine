use super::*;
use serde_json::json;

#[test]
fn translation_updates_pixels_hits_and_descendants_without_reflow() {
    let mut tree = json!([{"tag":2,"name":"RCTView","props":{"height":10,"width":10},"children":[
        {"tag":4,"name":"RCTView","props":{"flex":1,"backgroundColor":-65536,"onClick":true},"children":[]}
    ]},{"tag":6,"name":"RCTView","props":{"height":10,"width":10},"children":[]}]);
    let mut renderer = Renderer::default();
    renderer.commit(&tree, 40, 40, None).unwrap();
    tree[0]["props"]["transform"] = json!([{"translateX":15},{"translateY":20}]);
    let frame = renderer.commit(&tree, 40, 40, None).unwrap();
    assert_eq!(frame.hit(1., 1.), None);
    assert_eq!(frame.hit(16., 21.), Some(4));
    assert_eq!(frame.boxes[2].y, 10.);
    assert_eq!(frame.pixels[21 * 40 + 16], 0xff0000);
    assert_eq!(frame.pixels, render(&tree, 40, 40).unwrap().pixels);
}

#[test]
fn flex_row_and_rounded_border() {
    let tree = json!([{"tag":2,"name":"RCTView","props":{"flex":1,"padding":10,"gap":10,"flexDirection":"row","alignItems":"center"},"children":[
        {"tag":4,"name":"RCTView","props":{"flex":1,"height":40,"borderWidth":3,"borderRadius":10,"borderColor":-65536,"backgroundColor":4278190335u32},"children":[]},
        {"tag":6,"name":"RCTView","props":{"width":30,"height":"100%"},"children":[]}
    ]}]);
    let frame = render(&tree, 160, 100).unwrap();
    assert_eq!(
        frame.boxes[1],
        Layout {
            tag: 4,
            x: 10.,
            y: 30.,
            width: 100.,
            height: 40.
        }
    );
    assert_eq!(
        frame.boxes[2],
        Layout {
            tag: 6,
            x: 120.,
            y: 10.,
            width: 30.,
            height: 80.
        }
    );
    assert_eq!(frame.pixels[30 * 160 + 10], 0xffffff);
    assert_eq!(frame.pixels[31 * 160 + 60], 0xff0000);
    assert_eq!(frame.pixels[50 * 160 + 60], 0x0000ff);
}

#[test]
fn hit_respects_ancestor_z_order_and_blocking_views() {
    let tree = json!([{"tag":2,"name":"RCTView","props":{"flex":1,"onClick":true},"children":[
        {"tag":4,"name":"RCTView","props":{"position":"absolute","width":30,"height":40,"zIndex":1},"children":[]},
        {"tag":6,"name":"RCTView","props":{"width":70,"height":50,"onClick":true},"children":[]}
    ]},{"tag":8,"name":"RCTView","props":{"position":"absolute","left":55,"width":10,"height":30},"children":[]}]);
    let frame = render(&tree, 100, 100).unwrap();
    assert_eq!(frame.hit(1., 1.), Some(2));
    assert_eq!(frame.hit(30., 1.), Some(6));
    assert_eq!(frame.hit(57., 1.), None);
    assert_eq!(frame.hit(99., 99.), Some(2));
    assert_eq!(frame.hit(100., 99.), None);
}

#[test]
fn counter_and_nested_inline_pressable() {
    let tree = json!([{"tag":2,"name":"RCTView","props":{"padding":20},"children":[
        {"tag":4,"name":"RCTText","props":{"onClick":true,"fontSize":20},"children":[
            {"tag":6,"name":"RCTRawText","props":{"text":"Result: "},"children":[]},
            {"tag":8,"name":"RCTVirtualText","props":{"onClick":true,"color":-65536},"children":[
                {"tag":10,"name":"RCTRawText","props":{"text":"28"},"children":[]}
            ]}
        ]}
    ]}]);
    let frame = render(&tree, 260, 100).unwrap();
    let b = frame.boxes[1];
    assert_eq!((b.x, b.y, b.width), (20., 20., 220.));
    assert!(b.height >= 20.);
    assert_eq!(frame.hit(21., 21.), Some(4));
    assert_eq!(frame.hit(19., 21.), None);
    assert!(frame.pixels.iter().any(|p| *p < 0x808080));
    let red = frame
        .pixels
        .iter()
        .position(|p| *p >> 16 == 255 && *p & 255 < 128)
        .unwrap();
    assert_eq!(frame.hit((red % 260) as f32, (red / 260) as f32), Some(8));
    let narrow = render(&tree, 84, 160).unwrap();
    assert!(narrow.boxes[1].height > b.height);
}

#[test]
fn depth_limit_includes_nested_views() {
    let mut tree = json!([]);
    for tag in 1..=65 {
        tree = json!([{"tag":tag,"name":"RCTView","props":{"flex":1},"children":tree}]);
    }
    assert!(render(&tree, 16, 16).is_err());
    assert_eq!(
        render(&tree[0]["children"], 16, 16).unwrap().boxes.len(),
        64
    );
}

#[test]
fn rejects_bad_inputs_and_accepts_unmount() {
    let empty = json!([]);
    assert!(render(&empty, 0, 50).is_err());
    assert!(render(&empty, u32::MAX, u32::MAX).is_err());
    assert!(render(&json!({}), 50, 50).is_err());
    let node = json!({"tag":2,"name":"RCTView","props":{},"children":[]});
    assert!(render(&json!([node, node]), 50, 50).is_err());
    let frame = render(&empty, 1, 1).unwrap();
    assert!(frame.boxes.is_empty());
    assert_eq!(frame.pixels, [0xffffff]);
}

#[test]
fn retained_scene_repaints_old_and_new_bounds_and_matches_full_render() {
    let view = |x, color| {
        json!([{"tag":2,"name":"RCTView","props":{"flex":1,"backgroundColor":-16711936},"children":[
            {"tag":4,"name":"RCTView","props":{"position":"absolute","left":x,"top":10,"width":20,"height":15,"backgroundColor":color},"children":[]},
            {"tag":6,"name":"RCTView","props":{"position":"absolute","left":28,"top":8,"width":7,"height":8,"backgroundColor":-16776961},"children":[]}
        ]}])
    };
    let mut renderer = Renderer::default();
    let a = view(4, -65536);
    renderer.commit(&a, 100, 80, None).unwrap();
    let id = renderer.scene.layers[&4].id;
    assert_eq!(renderer.commit(&a, 100, 80, None).unwrap().damage, None);
    let b = view(19, 0x7f00ffff);
    let updated = renderer.commit(&b, 100, 80, None).unwrap();
    let r = updated.damage.unwrap();
    assert_eq!([r.x, r.y, r.width, r.height], [4., 10., 35., 15.]);
    assert_eq!(updated.pixels, render(&b, 100, 80).unwrap().pixels);
    assert_eq!(renderer.scene.layers[&4].id, id);
    let mut c = b.clone();
    c[0]["children"].as_array_mut().unwrap().remove(0);
    assert_eq!(
        renderer.commit(&c, 100, 80, None).unwrap().pixels,
        render(&c, 100, 80).unwrap().pixels
    );
    assert_eq!(renderer.scene.layout.total_node_count(), 3);
    assert_eq!(
        renderer.commit(&c, 120, 70, None).unwrap().pixels,
        render(&c, 120, 70).unwrap().pixels
    );
    renderer.commit(&json!([]), 100, 80, None).unwrap();
    assert_eq!(renderer.scene.layout.total_node_count(), 1);
}

#[test]
fn removing_absolute_children_from_leaf_hidden_subtree_and_root() {
    let overlay = json!({"tag":4,"name":"RCTView","props":{"position":"absolute","width":12,"height":8},"children":[]});
    let sibling = json!({"tag":6,"name":"RCTView","props":{"height":10},"children":[]});
    let parent = |children: Value, display: &str| json!([{"tag":2,"name":"RCTView","props":{"width":40,"height":40,"display":display},"children":children}]);
    let mut r = Renderer::default();
    for tree in [
        parent(json!([overlay]), "flex"),
        parent(json!([]), "flex"),
        parent(json!([sibling, overlay]), "flex"),
        parent(json!([sibling]), "none"),
        json!([overlay]),
        json!([]),
    ] {
        let f = r.commit(&tree, 60, 60, None).unwrap();
        assert_eq!(f.boxes, render(&tree, 60, 60).unwrap().boxes);
    }
    assert_eq!(r.scene.layout.total_node_count(), 1);
}

#[test]
fn absolute_reparent_rounds_only_in_the_current_parent() {
    let mut tree = json!([{"tag":1,"name":"RCTView","props":{"width":100,"height":100},"children":[
        {"tag":3,"name":"RCTView","props":{"position":"absolute","left":20,"top":20,"width":40,"height":40},"children":[]},
        {"tag":2,"name":"RCTView","props":{"position":"absolute","left":0.4,"top":0.4,"width":40,"height":40},"children":[
            {"tag":4,"name":"RCTView","props":{"position":"absolute","left":10.4,"top":10.4,"width":20,"height":20,"backgroundColor":-65536,"onClick":true},"children":[]}
        ]}
    ]}]);
    let mut r = Renderer::default();
    r.commit(&tree, 100, 100, None).unwrap();
    tree[0]["children"][0]["children"] = tree[0]["children"][1]["children"].take();
    tree[0]["children"][1]["children"] = json!([]);
    let f = r.commit(&tree, 100, 100, None).unwrap();
    let full = render(&tree, 100, 100).unwrap();
    assert_eq!(f.boxes, full.boxes);
    assert_eq!(f.hit(40.5, 30.5), Some(4));
    assert_eq!(f.pixels, full.pixels);
}

#[test]
fn rejected_layout_never_becomes_visible_on_scroll_or_recovery() {
    let good = json!([{"tag":2,"name":"RCTScrollView","props":{"width":50,"height":50},"children":[
        {"tag":3,"name":"RCTView","props":{"width":50,"height":100,"onClick":true,"backgroundColor":-65536},"children":[]}
    ]}]);
    let mut rejected = good.clone();
    rejected[0]["children"][0]["props"]["backgroundColor"] = json!(-16711936);
    rejected[0]["children"].as_array_mut().unwrap().push(json!({"tag":4,"name":"RCTView","props":{"width":1000000,"aspectRatio":0.00001},"children":[]}));
    let mut r = Renderer::default();
    r.commit(&good, 60, 60, None).unwrap();
    assert!(r.commit(&rejected, 60, 60, None).is_err());
    assert!(r.wheel(10., 10., [0., 10.]).unwrap());
    assert_eq!(r.frame().pixels[610], 0xff0000);
    assert_eq!(r.frame().hit(10., 10.), Some(3));
    assert_eq!(
        r.commit(&good, 60, 60, None).unwrap().scrolls[0].1,
        [0., 10.]
    );
    assert_eq!(r.scene.layout.total_node_count(), 3);
}

#[test]
fn image_padding_cannot_escape_damage_bounds() {
    let dir = tempfile::tempdir().unwrap();
    image::RgbImage::from_pixel(4, 4, image::Rgb([255, 0, 0]))
        .save(dir.path().join("red.png"))
        .unwrap();
    let tree = json!([{"tag":2,"name":"RCTImageView","props":{"position":"absolute","left":30,"top":30,"width":40,"height":40,"padding":-20,"paddingTop":"-50%","source":[{"uri":"file:///assets/red.png"}]},"children":[]}]);
    let mut r = Renderer::default();
    let frame = r.commit(&tree, 100, 100, Some(dir.path())).unwrap();
    assert_eq!(frame.pixels[3030], 0xff0000);
    assert_eq!(frame.pixels[3029], 0xffffff);
    assert_eq!(frame.pixels[2930], 0xffffff);
    assert!(
        r.commit(&json!([]), 100, 100, Some(dir.path()))
            .unwrap()
            .pixels
            .iter()
            .all(|p| *p == 0xffffff)
    );
}

#[test]
fn reparenting_keeps_layout_ids_without_leaving_stale_hit_targets() {
    let child = json!({"tag":6,"name":"RCTView","props":{"width":12,"height":10,"onClick":true,"backgroundColor":-65536},"children":[]});
    let mut tree = json!([
        {"tag":2,"name":"RCTView","props":{"height":30},"children":[child]},
        {"tag":4,"name":"RCTView","props":{"height":30},"children":[]}
    ]);
    let mut r = Renderer::default();
    r.commit(&tree, 80, 80, None).unwrap();
    let id = r.scene.layers[&6].id;
    for i in [1, 0, 1] {
        tree[1 - i]["children"] = json!([]);
        tree[i]["children"] = json!([child]);
        let f = r.commit(&tree, 80, 80, None).unwrap();
        assert_eq!(f.hit(1., (i * 30 + 1) as f32), Some(6));
        assert_eq!(f.hit(1., ((1 - i) * 30 + 1) as f32), None);
        assert_eq!(f.pixels, render(&tree, 80, 80).unwrap().pixels);
        assert_eq!(r.scene.layers[&6].id, id);
    }
}

#[test]
fn scroll_recomposes_clipped_pixels_and_hits_without_layout_or_js_commit() {
    let tree = json!([{"tag":2,"name":"RCTScrollView","props":{"width":40,"height":20,"marginTop":5},"children":[
        {"tag":4,"name":"RCTScrollContentView","props":{},"children":[
            {"tag":6,"name":"RCTView","props":{"backgroundColor":-65536,"height":20,"onClick":true},"children":[]},
            {"tag":8,"name":"RCTView","props":{"backgroundColor":-16776961,"height":20,"onClick":true},"children":[]}
        ]}
    ]}]);
    let mut r = Renderer::default();
    let first = r.commit(&tree, 60, 50, None).unwrap();
    assert_eq!(first.hit(1., 6.), Some(6));
    assert_eq!(first.hit(1., 26.), None);
    assert_eq!(first.pixels[60 * 26 + 1], 0xffffff);
    assert!(!r.wheel(1., 26., [0., 15.]).unwrap());
    assert!(r.wheel(1., 10., [0., 15.]).unwrap());
    let f = r.frame();
    assert_eq!(f.scrolls, [(2, [0., 15.], [40., 40.])]);
    assert_eq!(f.hit(1., 2.), None);
    assert_eq!(f.hit(1., 6.), Some(6));
    assert_eq!(f.hit(1., 13.), Some(8));
    assert_eq!(
        (f.pixels[1], f.pixels[60 * 6 + 1], f.pixels[60 * 13 + 1]),
        (0xffffff, 0xff0000, 0xff)
    );
    assert_eq!(r.commit(&tree, 60, 50, None).unwrap().damage, None);
    assert!(r.scroll_to(2, None).unwrap());
    assert_eq!(r.frame().hit(1., 6.), Some(8));
    assert!(!r.scroll_to(2, Some([0., 200.])).unwrap());
    assert!(r.scroll_to(2, Some([0., 0.])).unwrap());
    assert_eq!(r.frame().pixels, render(&tree, 60, 50).unwrap().pixels);
}

#[test]
fn nested_wheel_transfers_remainder_but_not_through_an_overlay() {
    let mut tree = json!([{"tag":2,"name":"RCTScrollView","props":{"height":50},"children":[
        {"tag":4,"name":"RCTView","props":{"height":150},"children":[
            {"tag":6,"name":"RCTScrollView","props":{"height":30},"children":[
                {"tag":8,"name":"RCTView","props":{"height":60,"onClick":true},"children":[]}
            ]}
        ]}
    ]},{"tag":10,"name":"RCTView","props":{"position":"absolute","width":15,"height":20},"children":[]}]);
    let mut r = Renderer::default();
    r.commit(&tree, 100, 100, None).unwrap();
    assert!(!r.wheel(5., 5., [0., 38.]).unwrap());
    assert!(r.wheel(18., 5., [0., 38.]).unwrap());
    assert_eq!(r.frame().scrolls[0].1, [0., 8.]);
    assert_eq!(r.frame().scrolls[1].1, [0., 30.]);
    assert_eq!(r.frame().hit(18., 21.), Some(8));
    assert_eq!(r.frame().hit(18., 22.), None);
    tree[0]["children"][0]["props"]["height"] = json!(50);
    r.commit(&tree, 100, 100, None).unwrap();
    assert_eq!(r.frame().scrolls[0].1, [0., 0.]);
}

#[test]
fn horizontal_offset_clips_both_input_and_paint_and_resets_on_remount() {
    let tree = json!([{"tag":2,"name":"RCTView","props":{"width":25,"height":20,"overflow":"hidden"},"children":[
        {"tag":4,"name":"RCTScrollView","props":{"width":40,"height":20,"flexDirection":"row","contentOffset":{"x":40}},"children":[
            {"tag":6,"name":"RCTScrollContentView","props":{"flexDirection":"row"},"children":[
                {"tag":8,"name":"RCTView","props":{"width":40,"backgroundColor":-65536,"onClick":true},"children":[]},
                {"tag":10,"name":"RCTView","props":{"width":40,"backgroundColor":-16776961,"onClick":true},"children":[]}
            ]}
        ]}
    ]}]);
    let mut r = Renderer::default();
    let f = r.commit(&tree, 80, 40, None).unwrap();
    assert_eq!(f.hit(24., 10.), Some(10));
    assert_eq!(f.hit(25., 10.), None);
    assert_eq!([f.pixels[24], f.pixels[25]], [0xff, 0xffffff]);
    assert!(!r.wheel(25., 10., [-40., 0.]).unwrap());
    assert!(r.wheel(24., 10., [-40., 0.]).unwrap());
    assert_eq!(r.frame().hit(24., 10.), Some(8));
    r.commit(&json!([]), 80, 40, None).unwrap();
    assert_eq!(
        r.commit(&tree, 80, 40, None).unwrap().hit(24., 10.),
        Some(10)
    );
}

#[test]
fn partial_repaint_over_rounded_background_matches_full_surface() {
    let mut tree = json!([
        {"tag":2,"name":"RCTView","props":{"width":70,"height":50,"backgroundColor":-65536,"borderColor":-16776961,"borderWidth":2,"borderRadius":23},"children":[]},
        {"tag":4,"name":"RCTView","props":{"position":"absolute","width":7,"height":5,"backgroundColor":-16711936},"children":[]}
    ]);
    let mut r = Renderer::default();
    for n in 0..16 {
        tree[1]["props"]["left"] = json!(n);
        tree[1]["props"]["top"] = json!(15 - n);
        let f = r.commit(&tree, 100, 64, None).unwrap();
        let full = render(&tree, 100, 64).unwrap();
        assert_eq!(
            f.pixels.iter().zip(full.pixels).position(|(a, b)| *a != b),
            None,
            "corner changed at step {n}"
        );
    }
}

#[test]
fn partial_repaint_preserves_ink_across_damage_edges() {
    let mut tree = json!([
        {"tag":2,"name":"RCTView","props":{"position":"absolute","width":5,"height":5,"backgroundColor":-65536},"children":[]},
        {"tag":4,"name":"RCTText","props":{"fontSize":32,"fontStyle":"italic"},"children":[
            {"tag":6,"name":"RCTRawText","props":{"text":"Type AV 한글"},"children":[]}
        ]}
    ]);
    let mut r = Renderer::default();
    for n in 0..16 {
        tree[0]["props"]["left"] = json!(n * 7);
        tree[0]["props"]["top"] = json!(n * 2);
        let f = r.commit(&tree, 240, 64, None).unwrap();
        let full = render(&tree, 240, 64).unwrap();
        assert_eq!(
            f.pixels.iter().zip(full.pixels).position(|(a, b)| *a != b),
            None,
            "ink changed at step {n}"
        );
    }
}

#[test]
fn changing_inline_runs_reflows_retained_paragraph_and_removes_old_hits() {
    let tree = |text: &str| {
        json!([{"tag":2,"name":"RCTText","props":{},"children":[
           {"tag":4,"name":"RCTVirtualText","props":{"onClick":true},"children":[
              {"tag":6,"name":"RCTRawText","props":{"text":text},"children":[]}
           ]}
        ]}])
    };
    let mut r = Renderer::default();
    let long = tree("line one line two line three");
    let original = r.commit(&long, 50, 160, None).unwrap().boxes[0];
    let short = tree("a");
    let f = r.commit(&short, 50, 160, None).unwrap();
    assert!(original.height > f.boxes[0].height);
    assert_eq!(f.pixels, render(&short, 50, 160).unwrap().pixels);
    assert_eq!(f.hit(2., 2.), Some(4));
    assert_eq!(f.hit(2., 24.), None);
}

fn char_key(ch: &str) -> input::KeyInput {
    input::KeyInput {
        key: input::Key::Character(ch.into()),
        text: Some(ch.into()),
        modifiers: input::Modifiers::default(),
    }
}

fn named_key(key: input::Key, modifiers: input::Modifiers) -> input::KeyInput {
    input::KeyInput {
        key,
        text: None,
        modifiers,
    }
}

#[test]
fn singleline_input_renders_placeholder_text_caret_and_click_focus_blur() {
    let tree = json!([
        {"tag":2,"name":"RCTView","props":{"flex":1,"padding":10,"backgroundColor":-1},"children":[
            {"tag":4,"name":"RCTSinglelineTextInputView","props":{
                "width":180,"height":36,"padding":6,"fontSize":16,
                "placeholder":"이름 입력","placeholderTextColor":-65536,
                "color":-16777216,"backgroundColor":-1
            },"children":[]},
            {"tag":6,"name":"RCTView","props":{"height":30,"onClick":true},"children":[]}
        ]}
    ]);
    let mut r = Renderer::default();
    let f = r.commit(&tree, 220, 100, None).unwrap();
    // Placeholder renders in red; unfocused so no black caret pixels.
    let has_red = |px: &[u32]| px.iter().any(|&p| (p >> 16) > 200 && (p & 0xff) < 80);
    let has_black = |px: &[u32]| px.contains(&0x000000);
    assert!(has_red(&f.pixels));
    assert!(!has_black(&f.pixels));
    assert_eq!(r.focused_input(), None);
    assert_eq!(r.ime_area(), None);

    // Click inside TextInput to focus -> caret appears in black, IME area becomes available.
    let (hit, changed, events) = r.pointer_down_input(20., 25., false).unwrap();
    r.pointer_up_input();
    assert!(hit && changed);
    assert_eq!(r.focused_input(), Some(4));
    assert!(r.ime_area().is_some());
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].name(), "topFocus");
    assert_eq!(events[0].to_ipc_json()["type"], "input");
    assert!(has_black(&r.frame().pixels));

    // IME Korean composition: preedit replaces placeholder visually without emitting topChange.
    let (changed, events) = r
        .ime_input(input::ImeInput::Preedit {
            text: "ㅎ".into(),
            cursor: Some((0, 3)),
        })
        .unwrap();
    assert!(changed);
    assert!(events.is_empty());
    assert_eq!(r.input_text(4), Some(""));
    assert_eq!(r.input_preedit(4), Some("ㅎ"));
    assert!(!has_red(&r.frame().pixels));

    let (changed, events) = r
        .ime_input(input::ImeInput::Preedit {
            text: "한".into(),
            cursor: Some((0, 3)),
        })
        .unwrap();
    assert!(changed);
    assert!(events.is_empty());

    // IME commit inserts "한", emits topChange + topSelectionChange with UTF-16 selection.
    let (changed, events) = r.ime_input(input::ImeInput::Commit("한".into())).unwrap();
    assert!(changed);
    assert_eq!(r.input_text(4), Some("한"));
    assert_eq!(r.input_preedit(4), Some(""));
    assert_eq!(r.input_selection(4), Some((1, 1)));
    assert_eq!(
        events.iter().map(|e| e.name()).collect::<Vec<_>>(),
        vec!["topChange", "topSelectionChange"]
    );
    assert_eq!(events[0].event_count, 1);
    assert_eq!(events[0].text, "한");
    assert_eq!(events[0].selection, (1, 1));

    // Click outside blurs and removes caret.
    let before_blur = r.frame().pixels.clone();
    let (hit, changed, events) = r.pointer_down_input(20., 60., false).unwrap();
    r.pointer_up_input();
    assert!(!hit && changed);
    assert_eq!(r.focused_input(), None);
    assert_eq!(r.ime_area(), None);
    assert_eq!(
        events.iter().map(|e| e.name()).collect::<Vec<_>>(),
        vec!["topEndEditing", "topBlur"]
    );
    assert_ne!(before_blur, r.frame().pixels);
}

#[test]
fn korean_ime_preedit_commits_on_blur_submit_and_click() {
    let tree = json!([
        {"tag":4,"name":"RCTSinglelineTextInputView","props":{"width":200,"height":36,"fontSize":16},"children":[]}
    ]);
    let mut r = Renderer::default();
    r.commit(&tree, 220, 60, None).unwrap();

    // Focus -> preedit "한" -> blur commits "한" before endEditing/blur.
    r.input_command(4, input::InputCommand::Focus).unwrap();
    r.ime_input(input::ImeInput::Preedit {
        text: "한".into(),
        cursor: None,
    })
    .unwrap();
    let (_, events) = r.input_command(4, input::InputCommand::Blur).unwrap();
    assert_eq!(r.input_text(4), Some("한"));
    assert_eq!(
        events.iter().map(|e| e.name()).collect::<Vec<_>>(),
        vec![
            "topChange",
            "topSelectionChange",
            "topEndEditing",
            "topBlur"
        ]
    );

    // Focus -> preedit "글" -> Enter commits "글", then emits keyPress/submitEditing/endEditing/blur.
    r.input_command(4, input::InputCommand::Focus).unwrap();
    r.ime_input(input::ImeInput::Preedit {
        text: "글".into(),
        cursor: None,
    })
    .unwrap();
    let (_, events) = r
        .key_input(named_key(input::Key::Enter, input::Modifiers::default()))
        .unwrap();
    assert_eq!(r.input_text(4), Some("한글"));
    assert_eq!(r.focused_input(), None);
    assert_eq!(
        events.iter().map(|e| e.name()).collect::<Vec<_>>(),
        vec![
            "topChange",
            "topSelectionChange",
            "topKeyPress",
            "topSubmitEditing",
            "topEndEditing",
            "topBlur"
        ]
    );
    assert_eq!(events[3].text, "한글");

    // Focus -> preedit "!" -> click at far left commits "!" and places caret at 0.
    r.input_command(4, input::InputCommand::Focus).unwrap();
    r.ime_input(input::ImeInput::Preedit {
        text: "!".into(),
        cursor: None,
    })
    .unwrap();
    let (hit, _, events) = r.pointer_down_input(0.5, 18., false).unwrap();
    r.pointer_up_input();
    assert!(hit);
    assert_eq!(r.input_text(4), Some("한글!"));
    assert_eq!(r.input_selection(4), Some((0, 0)));
    assert!(
        events
            .iter()
            .any(|e| e.name() == "topChange" && e.text == "한글!")
    );
}

#[test]
fn secure_text_entry_masks_display_disables_ime_and_keeps_placeholder_unmasked() {
    let secure_tree = json!([
        {"tag":4,"name":"RCTSinglelineTextInputView","props":{
            "width":180,"height":36,"fontSize":16,"secureTextEntry":true,
            "placeholder":"Password","placeholderTextColor":-65536,"color":-16777216
        },"children":[]}
    ]);
    let plain_bullets = json!([
        {"tag":4,"name":"RCTSinglelineTextInputView","props":{
            "width":180,"height":36,"fontSize":16,"text":"•••","color":-16777216
        },"children":[]}
    ]);
    let plain_abc = json!([
        {"tag":4,"name":"RCTSinglelineTextInputView","props":{
            "width":180,"height":36,"fontSize":16,"text":"abc","color":-16777216
        },"children":[]}
    ]);
    let mut r = Renderer::default();
    let f = r.commit(&secure_tree, 200, 50, None).unwrap();
    assert!(f.pixels.iter().any(|&p| (p >> 16) > 200 && (p & 0xff) < 80));

    r.input_command(4, input::InputCommand::Focus).unwrap();
    // IME must stay disabled for secureTextEntry.
    assert_eq!(r.ime_area(), None);
    let (changed, events) = r.ime_input(input::ImeInput::Commit("한".into())).unwrap();
    assert!(!changed && events.is_empty());

    for ch in ["a", "b", "c"] {
        r.key_input(char_key(ch)).unwrap();
    }
    assert_eq!(r.input_text(4), Some("abc"));
    r.input_command(4, input::InputCommand::Blur).unwrap();
    assert_eq!(
        r.frame().pixels,
        render(&plain_bullets, 200, 50).unwrap().pixels
    );
    assert_ne!(
        r.frame().pixels,
        render(&plain_abc, 200, 50).unwrap().pixels
    );
}

#[test]
fn editing_selection_max_length_and_utf16_offsets() {
    let tree = json!([
        {"tag":4,"name":"RCTSinglelineTextInputView","props":{"width":200,"height":36,"maxLength":5},"children":[]}
    ]);
    let mut r = Renderer::default();
    r.commit(&tree, 220, 60, None).unwrap();
    r.input_command(4, input::InputCommand::Focus).unwrap();

    r.key_input(char_key("a")).unwrap();
    r.ime_input(input::ImeInput::Commit("한😀b".into()))
        .unwrap();
    assert_eq!(r.input_text(4), Some("a한😀b"));
    assert_eq!(r.input_selection(4), Some((5, 5)));

    // maxLength is 5 UTF-16 units; extra character is rejected.
    let (changed, events) = r.key_input(char_key("z")).unwrap();
    assert!(!changed);
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].name(), "topKeyPress");
    assert_eq!(r.input_text(4), Some("a한😀b"));

    // Shift+ArrowLeft twice selects "😀b" (UTF-16 range 2..5).
    let shift = input::Modifiers {
        shift: true,
        ..Default::default()
    };
    r.key_input(named_key(input::Key::ArrowLeft, shift))
        .unwrap();
    let (_, events) = r
        .key_input(named_key(input::Key::ArrowLeft, shift))
        .unwrap();
    assert_eq!(r.input_selection(4), Some((2, 5)));
    assert_eq!(events[0].name(), "topSelectionChange");
    assert_eq!(events[0].selection, (2, 5));

    // Typing "X" replaces selected "😀b".
    r.key_input(char_key("X")).unwrap();
    assert_eq!(r.input_text(4), Some("a한X"));
    assert_eq!(r.input_selection(4), Some((3, 3)));

    // Home -> Delete removes 'a'.
    r.key_input(named_key(input::Key::Home, input::Modifiers::default()))
        .unwrap();
    assert_eq!(r.input_selection(4), Some((0, 0)));
    r.key_input(named_key(input::Key::Delete, input::Modifiers::default()))
        .unwrap();
    assert_eq!(r.input_text(4), Some("한X"));

    // Ctrl+A -> Backspace clears everything.
    let ctrl = input::Modifiers {
        control: true,
        ..Default::default()
    };
    r.key_input(input::KeyInput {
        key: input::Key::Character("a".into()),
        text: Some("a".into()),
        modifiers: ctrl,
    })
    .unwrap();
    assert_eq!(r.input_selection(4), Some((0, 2)));
    let (_, events) = r
        .key_input(named_key(
            input::Key::Backspace,
            input::Modifiers::default(),
        ))
        .unwrap();
    assert_eq!(r.input_text(4), Some(""));
    assert_eq!(
        events.iter().map(|e| e.name()).collect::<Vec<_>>(),
        vec!["topKeyPress", "topChange", "topSelectionChange"]
    );

    // Backspace on empty input still emits topKeyPress("Backspace").
    let (changed, events) = r
        .key_input(named_key(
            input::Key::Backspace,
            input::Modifiers::default(),
        ))
        .unwrap();
    assert!(!changed);
    assert_eq!(events.len(), 1);
    assert_eq!(
        events[0].kind,
        input::InputEventKind::KeyPress("Backspace".into())
    );
}

#[test]
fn multiline_input_newline_vertical_navigation_scroll_and_submit_behavior() {
    let tree = json!([
        {"tag":4,"name":"RCTMultilineTextInputView","props":{
            "width":120,"height":40,"fontSize":14,"padding":2
        },"children":[]},
        {"tag":6,"name":"RCTMultilineTextInputView","props":{
            "width":120,"height":40,"submitBehavior":"submit"
        },"children":[]}
    ]);
    let mut r = Renderer::default();
    r.commit(&tree, 160, 120, None).unwrap();

    // Default multiline Enter inserts newline and moves caret to line 2.
    r.input_command(4, input::InputCommand::Focus).unwrap();
    r.ime_input(input::ImeInput::Commit("line1".into()))
        .unwrap();
    let line1_y = r.ime_area().unwrap().y;
    let (_, events) = r
        .key_input(named_key(input::Key::Enter, input::Modifiers::default()))
        .unwrap();
    assert_eq!(r.input_text(4), Some("line1\n"));
    assert_eq!(
        events.iter().map(|e| e.name()).collect::<Vec<_>>(),
        vec!["topKeyPress", "topChange", "topSelectionChange"]
    );
    let line2_y = r.ime_area().unwrap().y;
    assert!(line2_y > line1_y);

    // Type second line, then ArrowUp moves caret back to line 1.
    r.ime_input(input::ImeInput::Commit("ab".into())).unwrap();
    assert_eq!(r.input_selection(4), Some((8, 8)));
    r.key_input(named_key(input::Key::ArrowUp, input::Modifiers::default()))
        .unwrap();
    let sel_up = r.input_selection(4).unwrap();
    assert!(sel_up.0 <= 5 && sel_up.0 == sel_up.1);
    assert!((r.ime_area().unwrap().y - line1_y).abs() < 1.0);

    // Overflowing lines trigger vertical auto-scroll and mouse wheel can scroll back up.
    r.key_input(named_key(input::Key::End, input::Modifiers::default()))
        .unwrap();
    r.key_input(named_key(
        input::Key::ArrowDown,
        input::Modifiers::default(),
    ))
    .unwrap();
    r.ime_input(input::ImeInput::Commit("\n3\n4\n5".into()))
        .unwrap();
    let scrolled_y = r.frame().input_metrics(4).unwrap().scroll[1];
    assert!(scrolled_y > 0.0);
    assert!(r.wheel(20., 20., [0., -20.]).unwrap());
    assert!(r.frame().input_metrics(4).unwrap().scroll[1] < scrolled_y);

    // submitBehavior="submit": Enter submits without blur; Shift+Enter inserts newline.
    r.input_command(6, input::InputCommand::Focus).unwrap();
    r.ime_input(input::ImeInput::Commit("hello".into()))
        .unwrap();
    let (_, events) = r
        .key_input(named_key(input::Key::Enter, input::Modifiers::default()))
        .unwrap();
    assert_eq!(r.focused_input(), Some(6));
    assert_eq!(
        events.iter().map(|e| e.name()).collect::<Vec<_>>(),
        vec!["topKeyPress", "topSubmitEditing"]
    );
    let (_, events) = r
        .key_input(named_key(
            input::Key::Enter,
            input::Modifiers {
                shift: true,
                ..Default::default()
            },
        ))
        .unwrap();
    assert_eq!(r.input_text(6), Some("hello\n"));
    assert!(events.iter().any(|e| e.name() == "topChange"));
}

#[test]
fn js_commands_controlled_vs_uncontrolled_autofocus_tab_and_editable() {
    let mut tree = json!([
        {"tag":4,"name":"RCTSinglelineTextInputView","props":{
            "width":160,"height":32,"text":"init","autoFocus":true
        },"children":[]},
        {"tag":6,"name":"RCTSinglelineTextInputView","props":{
            "width":160,"height":32,"editable":false,"text":"readonly"
        },"children":[]},
        {"tag":8,"name":"RCTSinglelineTextInputView","props":{
            "width":160,"height":32,"caretHidden":true
        },"children":[]}
    ]);
    let mut r = Renderer::default();
    r.commit(&tree, 200, 120, None).unwrap();
    assert_eq!(r.focused_input(), Some(4));
    let events = r.take_input_events();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].name(), "topFocus");

    // User types "!" -> event_count becomes 1.
    r.key_input(char_key("!")).unwrap();
    assert_eq!(r.input_text(4), Some("init!"));

    // Uncontrolled re-commit with unchanged props.text keeps native text "init!".
    r.commit(&tree, 200, 120, None).unwrap();
    assert_eq!(r.input_text(4), Some("init!"));

    // Stale setTextAndSelection (eventCount 0 != 1) is ignored.
    r.input_command(
        4,
        input::InputCommand::SetTextAndSelection {
            event_count: 0,
            text: Some("stale".into()),
            start: Some(0),
            end: Some(0),
        },
    )
    .unwrap();
    assert_eq!(r.input_text(4), Some("init!"));

    // Matching setTextAndSelection (eventCount 1) applies controlled rejection & selection.
    r.input_command(
        4,
        input::InputCommand::SetTextAndSelection {
            event_count: 1,
            text: Some("init".into()),
            start: Some(1),
            end: Some(3),
        },
    )
    .unwrap();
    assert_eq!(r.input_text(4), Some("init"));
    assert_eq!(r.input_selection(4), Some((1, 3)));

    // Tab skips non-editable tag 6 and focuses tag 8.
    let (_, events) = r
        .key_input(named_key(input::Key::Tab, input::Modifiers::default()))
        .unwrap();
    assert_eq!(r.focused_input(), Some(8));
    assert_eq!(
        events.iter().map(|e| (e.tag, e.name())).collect::<Vec<_>>(),
        vec![
            (4, "topKeyPress"),
            (4, "topEndEditing"),
            (4, "topBlur"),
            (8, "topFocus"),
        ]
    );
    // caretHidden=true on tag 8 draws no caret even when focused and empty.
    let b8 = r.frame().boxes.iter().find(|b| b.tag == 8).unwrap();
    let y0 = b8.y as usize;
    let y1 = (b8.y + b8.height) as usize;
    assert!(
        r.frame().pixels[y0 * 200..y1 * 200]
            .iter()
            .all(|&p| p == 0xffffff)
    );

    // Marking focused tag 8 non-editable blurs it on commit.
    tree[2]["props"]["editable"] = json!(false);
    r.commit(&tree, 200, 120, None).unwrap();
    assert_eq!(r.focused_input(), None);
    let events = r.take_input_events();
    assert_eq!(
        events.iter().map(|e| (e.tag, e.name())).collect::<Vec<_>>(),
        vec![(8, "topEndEditing"), (8, "topBlur")]
    );
}

#[test]
fn singleline_horizontal_scroll_and_click_drag_selection() {
    let tree = json!([
        {"tag":4,"name":"RCTSinglelineTextInputView","props":{
            "width":60,"height":32,"fontSize":16,"padding":2
        },"children":[]}
    ]);
    let mut r = Renderer::default();
    r.commit(&tree, 120, 60, None).unwrap();
    r.input_command(4, input::InputCommand::Focus).unwrap();
    r.ime_input(input::ImeInput::Commit("abcdefghijklmnopqrstuvwxyz".into()))
        .unwrap();
    let scroll_end = r.frame().input_metrics(4).unwrap().scroll[0];
    assert!(scroll_end > 0.0);

    // Home jumps caret back to 0 and resets horizontal scroll.
    r.key_input(named_key(input::Key::Home, input::Modifiers::default()))
        .unwrap();
    assert_eq!(r.input_selection(4), Some((0, 0)));
    assert_eq!(r.frame().input_metrics(4).unwrap().scroll[0], 0.0);

    // Click near left edge then drag right selects a prefix.
    r.pointer_down_input(2.5, 16., false).unwrap();
    let (_, events) = r.pointer_drag_input(48., 16.).unwrap();
    r.pointer_up_input();
    let (start, end) = r.input_selection(4).unwrap();
    assert_eq!(start, 0);
    assert!(end > 1);
    assert!(events.iter().any(|e| e.name() == "topSelectionChange"));
}
