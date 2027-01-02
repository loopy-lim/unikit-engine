use core::{mem::offset_of, slice};

#[repr(C)]
#[derive(Clone, Copy, Default, Debug)]
pub(super) struct Layout {
    pub(super) x: f32,
    pub(super) y: f32,
    pub(super) w: f32,
    pub(super) h: f32,
    pub(super) scale: f32,
}
#[repr(C)]
#[derive(Clone, Copy, Default, Debug)]
pub(super) struct Style {
    pub(super) background: u32,
    pub(super) foreground: u32,
    pub(super) radius: f32,
    pub(super) size: f32,
    pub(super) line_height: f32,
    pub(super) clip: u32,
    pub(super) alignment: u32,
    pub(super) bold_start: u32,
    pub(super) bold_end: u32,
    pub(super) content_x: f32,
    pub(super) content_y: f32,
    pub(super) content_width: f32,
}
#[repr(C)]
#[derive(Clone, Copy, Default, Debug)]
pub(super) struct Mutation {
    pub(super) op: u32,
    pub(super) kind: u32,
    pub(super) tag: i32,
    pub(super) parent: i32,
    pub(super) index: i32,
    pub(super) offset: u32,
    pub(super) len: u32,
    pub(super) keep_image: u32,
    pub(super) generation: u64,
    pub(super) layout: Layout,
    pub(super) style: Style,
    pub(super) scroll_disabled: u32,
    pub(super) affine: [f32; 6],
    pub(super) opacity: f32,
    pub(super) event_count: i32,
    pub(super) placeholder_offset: u32,
    pub(super) placeholder_len: u32,
    pub(super) placeholder_rgba: u32,
    pub(super) input_limit: u32,
    pub(super) input_bold: u32,
    pub(super) screen_hidden: u32,
    pub(super) corners: [f32; 3],
    pub(super) pointer_events: u32,
    pub(super) tab_stop: u32,
    pub(super) horizontal: u32,
    pub(super) initial_offset: f32,
    pub(super) indicator_rgba: u32,
    pub(super) snap_interval: f32,
    pub(super) snap_mode: u32,
    pub(super) snap_offset: u32,
    pub(super) snap_count: u32,
    pub(super) free_edges: u32,
    pub(super) disable_interval_momentum: u32,
    pub(super) anchor_from: u32,
    pub(super) autoscroll_threshold: u32,
    pub(super) cursor: u32,
    pub(super) image_mode: u32,
    pub(super) image_tinted: u32,
    pub(super) image_scale: f32,
    pub(super) run_offset: u32,
    pub(super) run_count: u32,
    pub(super) max_lines: u32,
    pub(super) tail_ellipsis: u32,
    pub(super) border_widths: [f32; 4],
    pub(super) border_colors: [u32; 4],
    pub(super) input_flags: u32,
    pub(super) accessibility: u32,
    pub(super) role_offset: u32,
    pub(super) role_len: u32,
    pub(super) label_offset: u32,
    pub(super) label_len: u32,
    pub(super) value_offset: u32,
    pub(super) value_len: u32,
    pub(super) content_height: f32,
    pub(super) overlay_flags: u32,
    pub(super) actions_offset: u32,
    pub(super) actions_len: u32,
    pub(super) svg_offset: u32,
    pub(super) svg_len: u32,
    pub(super) effects_offset: u32,
    pub(super) effects_len: u32,
    pub(super) border_styles: [u8; 4],
    pub(super) selectable: u32,
    pub(super) vertical_radii: [f32; 4],
    pub(super) filter_offset: u32,
    pub(super) filter_count: u32,
    pub(super) z_index: i32,
    pub(super) view_flags: u32,
    pub(super) hit_slop: [f32; 4],
    pub(super) outline_width: f32,
    pub(super) outline_offset: f32,
    pub(super) outline_color: u32,
    pub(super) outline_style: u32,
    pub(super) image_blur: f32,
    pub(super) input_font_id: u32,
    pub(super) input_weight: u32,
    pub(super) input_italic: u32,
    pub(super) input_letter_spacing: f32,
    pub(super) mix_blend_mode: u32,
    pub(super) image_fallback_offset: u32,
    pub(super) image_fallback_len: u32,
    pub(super) image_method_offset: u32,
    pub(super) image_method_len: u32,
    pub(super) image_body_offset: u32,
    pub(super) image_body_len: u32,
    pub(super) image_headers_offset: u32,
    pub(super) image_headers_len: u32,
    pub(super) image_fade_ms: f32,
    pub(super) cap_insets: [f32; 4],
    pub(super) attachment_offset: u32,
    pub(super) attachment_count: u32,
    pub(super) minimum_font_size: f32,
}
#[repr(C)]
#[derive(Clone, Copy)]
pub(super) struct TextRun {
    pub(super) end: u32,
    pub(super) rgba: u32,
    pub(super) bold: u32,
    pub(super) font_id: u32,
    pub(super) italic: u32,
    pub(super) size: f32,
    pub(super) line_height: f32,
    pub(super) letter_spacing: f32,
    pub(super) decoration: u32,
    pub(super) decoration_style: u32,
    pub(super) decoration_rgba: u32,
    pub(super) shadow_x: f32,
    pub(super) shadow_y: f32,
    pub(super) shadow_blur: f32,
    pub(super) shadow_rgba: u32,
    pub(super) variant: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub(super) struct ImageResult {
    pub(super) width: i32,
    pub(super) height: i32,
}
pub(super) fn image_updates(items: &[Mutation]) -> impl Iterator<Item = &Mutation> {
    items
        .iter()
        .filter(|item| item.kind == 4 && matches!(item.op, 1 | 16) && item.keep_image == 0)
}
#[repr(C)]
pub(super) struct Batch {
    pub(super) version: u32,
    pub(super) size: u32,
    pub(super) surface: i32,
    pub(super) root: i32,
    pub(super) epoch: u64,
    pub(super) transaction: u64,
    pub(super) items: *const Mutation,
    pub(super) count: u32,
    pub(super) bytes: *const u8,
    pub(super) len: u32,
    pub(super) image_count: u32,
    pub(super) images: *mut ImageResult,
}
impl Batch {
    pub(super) fn valid_header([version, size]: [u32; 2]) -> bool {
        version == 24 && size as usize == size_of::<Self>()
    }

    pub(super) unsafe fn contents(&self) -> Option<(&[Mutation], &[u8])> {
        let items = unsafe { borrowed(self.items, self.count) }?;
        let bytes = unsafe { borrowed(self.bytes, self.len) }?;
        if image_updates(items).count() != self.image_count as usize
            || (self.image_count != 0 && (self.images.is_null() || !self.images.is_aligned()))
        {
            return None;
        }
        Some((items, bytes))
    }
}
#[repr(C)]
pub(super) struct Request {
    pub(super) bytes: *const u8,
    pub(super) len: u32,
    pub(super) style: Style,
    pub(super) min_w: f32,
    pub(super) max_w: f32,
    pub(super) min_h: f32,
    pub(super) max_h: f32,
    pub(super) scale: f32,
    pub(super) runs: *const TextRun,
    pub(super) run_count: u32,
    pub(super) max_lines: u32,
    pub(super) tail_ellipsis: u32,
    pub(super) placeholders: *const (),
    pub(super) placeholder_count: u32,
    pub(super) minimum_font_size: f32,
}
#[repr(C)]
pub(super) struct Measurement {
    pub(super) w: f32,
    pub(super) h: f32,
    pub(super) baseline: f32,
}
const _: () = {
    assert!(offset_of!(Mutation, scroll_disabled) == 108);
    assert!(offset_of!(Mutation, input_bold) == 160);
    assert!(offset_of!(Mutation, pointer_events) == 180);
    assert!(offset_of!(Mutation, tab_stop) == 184);
    assert!(offset_of!(Mutation, horizontal) == 188 && offset_of!(Mutation, initial_offset) == 192);
    assert!(offset_of!(Mutation, snap_interval) == 200 && offset_of!(Mutation, snap_mode) == 204);
    assert!(offset_of!(Mutation, snap_offset) == 208 && offset_of!(Mutation, free_edges) == 216);
    assert!(offset_of!(Mutation, disable_interval_momentum) == 220);
    assert!(
        offset_of!(Mutation, anchor_from) == 224
            && offset_of!(Mutation, autoscroll_threshold) == 228
    );
    assert!(offset_of!(Mutation, cursor) == 232);
    assert!(offset_of!(Mutation, image_mode) == 236 && offset_of!(Mutation, image_scale) == 244);
    assert!(size_of::<TextRun>() == 64 && offset_of!(Mutation, run_offset) == 248);
    assert!(offset_of!(TextRun, shadow_x) == 44 && offset_of!(TextRun, variant) == 60);
    assert!(
        offset_of!(Mutation, border_widths) == 264 && offset_of!(Mutation, border_colors) == 280
    );
    assert!(size_of::<Mutation>() == 520 && offset_of!(Mutation, generation) == 32);
    assert!(offset_of!(Mutation, filter_offset) == 384);
    assert!(offset_of!(Mutation, z_index) == 392 && offset_of!(Mutation, view_flags) == 396);
    assert!(offset_of!(Mutation, hit_slop) == 400 && offset_of!(Mutation, outline_width) == 416);
    assert!(offset_of!(Mutation, image_blur) == 432 && offset_of!(Mutation, input_font_id) == 436);
    assert!(offset_of!(Mutation, input_letter_spacing) == 448 && offset_of!(Mutation, mix_blend_mode) == 452);
    assert!(offset_of!(Mutation, image_fallback_offset) == 456 && offset_of!(Mutation, image_headers_len) == 484);
    assert!(offset_of!(Mutation, image_fade_ms) == 488 && offset_of!(Mutation, cap_insets) == 492);
    assert!(offset_of!(Mutation, attachment_offset) == 508 && offset_of!(Mutation, attachment_count) == 512);
    assert!(offset_of!(Mutation, minimum_font_size) == 516);
    assert!(offset_of!(Mutation, svg_offset) == 344);
    assert!(offset_of!(Mutation, effects_offset) == 352);
    assert!(offset_of!(Mutation, border_styles) == 360);
    assert!(offset_of!(Mutation, vertical_radii) == 368);
    assert!(offset_of!(Mutation, content_height) == 328);
    assert!(offset_of!(Mutation, actions_len) == 340);
    assert!(offset_of!(Mutation, input_flags) == 296);
    assert!(offset_of!(Mutation, role_offset) == 304);
    assert!(offset_of!(Mutation, keep_image) == 28);
    assert!(size_of::<Batch>() == 72 && offset_of!(Batch, bytes) == 48);
    assert!(size_of::<ImageResult>() == 8 && offset_of!(Batch, images) == 64);
    assert!(size_of::<Request>() == 120 && offset_of!(Request, runs) == 80 && offset_of!(Request, placeholders) == 104);
    assert!(offset_of!(Request, minimum_font_size) == 116);
};

pub(super) unsafe fn borrowed<'a, T>(data: *const T, len: u32) -> Option<&'a [T]> {
    if len == 0 {
        return Some(&[]);
    }
    if data.is_null() || !data.is_aligned() || len > 16_777_216 {
        return None;
    }
    Some(unsafe { slice::from_raw_parts(data, len as usize) })
}
pub(super) fn valid_run(text: &str, s: Style) -> bool {
    (s.bold_start < s.bold_end || s.bold_end == 0 && s.bold_start == 0)
        && text.is_char_boundary(s.bold_start as usize)
        && text.is_char_boundary(s.bold_end as usize)
}
pub(super) fn valid_text(s: Style) -> bool {
    s.alignment <= 14
        && s.alignment & 7 != 7
        && s.content_x.is_finite()
        && s.content_y.is_finite()
        && s.content_width.is_finite()
        && s.content_width >= 0.
        && s.size.is_finite()
        && s.size > 0.
        && s.line_height.is_finite()
        && s.line_height >= 0.
}

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Input {
    pub(super) surface: i32,
    pub tag: i32,
    pub(super) epoch: u64,
    pub(super) generation: u64,
    pub(super) time_ns: u64,
    pub phase: u32,
    pub(super) x: f32,
    pub(super) y: f32,
    pub(super) local_x: f32,
    pub(super) local_y: f32,
    pub(super) pointer_flags: u32,
}
const _: () = assert!(size_of::<Input>() == 56 && offset_of!(Input, pointer_flags) == 52);

#[cfg(feature = "runtime")]
#[derive(Clone, Copy)]
#[repr(C)]
pub(crate) struct ScrollCommand {
    pub(super) epoch: u64,
    pub(super) generation: u64,
    pub(super) tag: i32,
    pub(super) action: u32,
    pub(super) animated: u32,
    pub(super) x: f32,
    pub(super) y: f32,
}
#[cfg(feature = "runtime")]
impl ScrollCommand {
    pub(crate) fn replaces(self, input: Input) -> bool {
        self.action != 2
            && self.tag == input.tag
            && self.epoch == input.epoch
            && self.generation == input.generation
    }
}
#[cfg(feature = "runtime")]
const _: () = assert!(size_of::<ScrollCommand>() == 40 && offset_of!(ScrollCommand, x) == 28);
