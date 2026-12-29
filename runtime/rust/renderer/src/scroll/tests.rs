use super::*;

fn viewport(
    tag: i32,
    parent: Option<i32>,
    content: [f32; 2],
    size: [f32; 2],
    initial: [f32; 2],
    enabled: bool,
) -> Viewport {
    Viewport {
        tag,
        parent,
        content,
        size,
        initial,
        enabled,
    }
}

#[test]
fn sync_initializes_new_preserves_existing_and_removes_stale_tags() {
    let mut state = ScrollState::default();
    let v1 = viewport(1, None, [200.0, 500.0], [100.0, 100.0], [30.0, 60.0], true);
    let v2 = viewport(
        2,
        Some(1),
        [100.0, 300.0],
        [100.0, 100.0],
        [-10.0, 999.0],
        true,
    );
    state.sync(&[v1, v2]);

    assert_eq!(state.offset(1), [30.0, 60.0]);
    assert_eq!(state.offset(2), [0.0, 200.0]);

    assert!(state.wheel(1, [10.0, 20.0]));
    assert_eq!(state.offset(1), [40.0, 80.0]);

    let v1_updated = viewport(1, None, [200.0, 500.0], [100.0, 100.0], [0.0, 0.0], true);
    let v3 = viewport(3, None, [100.0, 250.0], [100.0, 100.0], [0.0, 45.0], true);
    state.sync(&[v1_updated, v3]);

    assert_eq!(state.offset(1), [40.0, 80.0]);
    assert_eq!(state.offset(2), [0.0, 0.0]);
    assert_eq!(state.offset(3), [0.0, 45.0]);
    assert!(!state.wheel(2, [0.0, 20.0]));
    assert!(!state.scroll_to(2, [0.0, 20.0]));
    assert!(!state.scroll_to_end(2));

    let v2_remounted = viewport(2, None, [100.0, 300.0], [100.0, 100.0], [0.0, 15.0], true);
    state.sync(&[v1_updated, v2_remounted]);
    assert_eq!(state.offset(2), [0.0, 15.0]);
}

#[test]
fn sync_clamps_on_resize_and_content_shrink() {
    let mut state = ScrollState::default();
    let clipped = viewport(10, None, [300.0, 400.0], [100.0, 150.0], [0.0, 0.0], true);
    state.sync(&[clipped]);

    assert!(state.scroll_to_end(10));
    assert_eq!(state.offset(10), [200.0, 250.0]);

    let grown_viewport = viewport(10, None, [300.0, 400.0], [220.0, 320.0], [0.0, 0.0], true);
    state.sync(&[grown_viewport]);
    assert_eq!(state.offset(10), [80.0, 80.0]);

    let shrunken_content = viewport(10, None, [180.0, 200.0], [220.0, 320.0], [0.0, 0.0], true);
    state.sync(&[shrunken_content]);
    assert_eq!(state.offset(10), [0.0, 0.0]);
}

#[test]
fn nested_wheel_transfers_residual_delta_both_directions_and_axes() {
    let mut state = ScrollState::default();
    let outer = viewport(1, None, [100.0, 300.0], [100.0, 100.0], [0.0, 0.0], true);
    let middle = viewport(
        2,
        Some(1),
        [100.0, 150.0],
        [100.0, 100.0],
        [0.0, 20.0],
        true,
    );
    let inner = viewport(
        3,
        Some(2),
        [200.0, 130.0],
        [100.0, 100.0],
        [0.0, 10.0],
        true,
    );
    state.sync(&[outer, middle, inner]);

    assert!(state.wheel(3, [40.0, 75.0]));
    assert_eq!(state.offset(3), [40.0, 30.0]);
    assert_eq!(state.offset(2), [0.0, 50.0]);
    assert_eq!(state.offset(1), [0.0, 25.0]);

    assert!(state.wheel(3, [-10.0, -90.0]));
    assert_eq!(state.offset(3), [30.0, 0.0]);
    assert_eq!(state.offset(2), [0.0, 0.0]);
    assert_eq!(state.offset(1), [0.0, 15.0]);

    assert!(state.wheel(3, [0.0, -50.0]));
    assert_eq!(state.offset(1), [0.0, 0.0]);
    assert!(!state.wheel(3, [0.0, -50.0]));
}

#[test]
fn cross_axis_nested_wheel_and_programmatic_clamping() {
    let mut state = ScrollState::default();
    let outer_vertical = viewport(1, None, [100.0, 400.0], [100.0, 100.0], [0.0, 0.0], true);
    let inner_horizontal = viewport(2, Some(1), [400.0, 100.0], [100.0, 100.0], [0.0, 0.0], true);
    state.sync(&[outer_vertical, inner_horizontal]);

    assert!(state.wheel(2, [35.0, 60.0]));
    assert_eq!(state.offset(2), [35.0, 0.0]);
    assert_eq!(state.offset(1), [0.0, 60.0]);

    assert!(state.scroll_to(2, [500.0, 500.0]));
    assert_eq!(state.offset(2), [300.0, 0.0]);
    assert_eq!(state.offset(1), [0.0, 60.0]);

    assert!(state.scroll_to(2, [-20.0, -5.0]));
    assert_eq!(state.offset(2), [0.0, 0.0]);
    assert!(state.offset(2)[0].is_sign_positive());
    assert!(state.offset(2)[1].is_sign_positive());
}

#[test]
fn wheel_does_not_bleed_rounding_error_to_parent() {
    let mut state = ScrollState::default();
    let outer = viewport(1, None, [100.0, 500.0], [100.0, 100.0], [0.0, 50.0], true);
    let inner = viewport(2, Some(1), [100.0, 500.0], [100.0, 100.0], [0.0, 0.1], true);
    state.sync(&[outer, inner]);

    assert!(state.wheel(2, [0.0, 0.2]));
    assert_eq!(state.offset(1), [0.0, 50.0]);
}

#[test]
fn disabled_scroll_skips_wheel_but_allows_programmatic_scroll() {
    let mut state = ScrollState::default();
    let outer = viewport(1, None, [100.0, 300.0], [100.0, 100.0], [0.0, 0.0], true);
    let middle = viewport(
        2,
        Some(1),
        [100.0, 300.0],
        [100.0, 100.0],
        [0.0, 10.0],
        false,
    );
    let inner = viewport(3, Some(2), [100.0, 120.0], [100.0, 100.0], [0.0, 0.0], true);
    state.sync(&[outer, middle, inner]);

    assert!(state.wheel(3, [0.0, 50.0]));
    assert_eq!(state.offset(3), [0.0, 20.0]);
    assert_eq!(state.offset(2), [0.0, 10.0]);
    assert_eq!(state.offset(1), [0.0, 30.0]);

    assert!(state.wheel(2, [0.0, 15.0]));
    assert_eq!(state.offset(2), [0.0, 10.0]);
    assert_eq!(state.offset(1), [0.0, 45.0]);

    assert!(state.scroll_to(2, [0.0, 75.0]));
    assert_eq!(state.offset(2), [0.0, 75.0]);
    assert!(!state.scroll_to(2, [0.0, 75.0]));

    assert!(state.scroll_to_end(2));
    assert_eq!(state.offset(2), [0.0, 200.0]);
    assert!(!state.scroll_to_end(2));

    let all_disabled = [
        viewport(1, None, [100.0, 300.0], [100.0, 100.0], [0.0, 0.0], false),
        viewport(
            2,
            Some(1),
            [100.0, 300.0],
            [100.0, 100.0],
            [0.0, 0.0],
            false,
        ),
    ];
    state.sync(&all_disabled);
    assert!(!state.wheel(2, [0.0, 25.0]));
    assert_eq!(state.offset(1), [0.0, 45.0]);
    assert_eq!(state.offset(2), [0.0, 200.0]);
}

#[test]
fn wheel_handles_cycles_missing_parents_and_non_finite_values() {
    let mut state = ScrollState::default();
    let a = viewport(1, Some(2), [100.0, 120.0], [100.0, 100.0], [0.0, 0.0], true);
    let b = viewport(2, Some(1), [100.0, 130.0], [100.0, 100.0], [0.0, 0.0], true);
    let self_loop = viewport(
        3,
        Some(3),
        [100.0, 120.0],
        [100.0, 100.0],
        [0.0, 0.0],
        false,
    );
    let orphan = viewport(
        4,
        Some(99),
        [100.0, 120.0],
        [100.0, 100.0],
        [0.0, 0.0],
        true,
    );
    state.sync(&[a, b, self_loop, orphan]);

    assert!(state.wheel(1, [0.0, 80.0]));
    assert_eq!(state.offset(1), [0.0, 20.0]);
    assert_eq!(state.offset(2), [0.0, 30.0]);
    assert!(!state.wheel(1, [0.0, 10.0]));
    assert!(!state.wheel(3, [0.0, 10.0]));

    assert!(state.wheel(4, [0.0, 50.0]));
    assert_eq!(state.offset(4), [0.0, 20.0]);

    assert!(!state.wheel(4, [f32::NAN, f32::INFINITY]));
    assert!(!state.scroll_to(4, [f32::NAN, f32::NAN]));
    assert_eq!(state.offset(4), [0.0, 20.0]);
    assert!(state.scroll_to(4, [0.0, f32::NEG_INFINITY]));
    assert_eq!(state.offset(4), [0.0, 0.0]);
}

#[test]
fn scroll_animation_survives_commits_but_not_wheel_commands_or_removal() {
    let mut state = ScrollState::default();
    let view = viewport(2, None, [100., 300.], [100., 100.], [0., 0.], true);
    state.sync(&[view]);
    let now = Instant::now();
    state.animate(2, None, now);
    assert!(state.advance(now + SCROLL_DURATION / 2));
    assert_eq!(state.offset(2), [0., 175.]);
    state.sync(&[view]);
    assert!(state.advance(now + SCROLL_DURATION));
    assert_eq!(state.offset(2), [0., 200.]);
    assert!(!state.animating());
    state.animate(2, Some([0., 20.]), now);
    state.wheel(2, [0., -10.]);
    assert!(!state.advance(now + SCROLL_DURATION));
    assert_eq!(state.offset(2), [0., 190.]);
    state.animate(2, None, now);
    state.scroll_to(2, [0., 30.]);
    assert!(!state.animating());
    state.animate(2, None, now);
    state.sync(&[]);
    state.sync(&[view]);
    assert!(!state.advance(now + SCROLL_DURATION));
    assert_eq!(state.offset(2), [0., 0.]);
}

#[test]
fn press_capture_threshold_and_cancellation() {
    let mut press = Press::default();
    assert_eq!(press.up(Some(1)), None);

    press.down(Some(7), [10.0, 10.0]);
    press.moved([13.0, 14.0]);
    assert_eq!(press.up(Some(7)), Some(7));
    assert_eq!(press.up(Some(7)), None);

    press.down(Some(7), [10.0, 10.0]);
    press.moved([10.0, 10.0 + DRAG_THRESHOLD]);
    assert_eq!(press.up(Some(7)), Some(7));

    press.down(Some(7), [10.0, 10.0]);
    press.moved([14.0, 10.0]);
    press.moved([17.0, 10.0]);
    press.moved([10.0, 10.0]);
    assert_eq!(press.up(Some(7)), None);

    press.down(Some(7), [10.0, 10.0]);
    press.cancel();
    assert_eq!(press.up(Some(7)), None);

    press.down(Some(7), [10.0, 10.0]);
    assert_eq!(press.up(Some(8)), None);
    assert_eq!(press.up(Some(7)), None);

    press.down(Some(7), [10.0, 10.0]);
    assert_eq!(press.up(None), None);

    press.down(None, [10.0, 10.0]);
    assert_eq!(press.up(None), None);
    assert_eq!(press.up(Some(7)), None);

    press.down(Some(7), [10.0, 10.0]);
    press.moved([f32::NAN, 10.0]);
    assert_eq!(press.up(Some(7)), None);

    press.moved([100.0, 100.0]);
    press.down(Some(7), [10.0, 10.0]);
    press.down(Some(9), [50.0, 50.0]);
    press.moved([52.0, 52.0]);
    assert_eq!(press.up(Some(7)), None);
    press.down(Some(9), [50.0, 50.0]);
    assert_eq!(press.up(Some(9)), Some(9));
}
