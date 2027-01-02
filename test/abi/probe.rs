#![no_std]

#[path = "../../runtime/src/scene/wire.rs"]
mod wire;
use core::mem::offset_of;
use wire::{
    Batch, ImageResult, Input, Layout, Measurement, Mutation, Request, ScrollCommand, Style,
    TextRun,
};

#[used]
#[cfg_attr(target_os = "macos", unsafe(link_section = "__TEXT,__wire"))]
#[cfg_attr(not(target_os = "macos"), unsafe(link_section = ".wire"))]
static LAYOUT: [usize; 32] = [
    size_of::<Batch>(),
    align_of::<Batch>(),
    offset_of!(Batch, items),
    offset_of!(Batch, images),
    size_of::<Layout>(),
    offset_of!(Layout, scale),
    size_of::<Style>(),
    offset_of!(Style, bold_end),
    size_of::<Mutation>(),
    align_of::<Mutation>(),
    offset_of!(Mutation, layout),
    offset_of!(Mutation, style),
    offset_of!(Mutation, event_count),
    offset_of!(Mutation, run_count),
    offset_of!(Mutation, overlay_flags),
    offset_of!(Mutation, filter_count),
    size_of::<Input>(),
    align_of::<Input>(),
    offset_of!(Input, phase),
    offset_of!(Input, pointer_flags),
    size_of::<ScrollCommand>(),
    offset_of!(ScrollCommand, x),
    offset_of!(ScrollCommand, action),
    offset_of!(ScrollCommand, animated),
    size_of::<ImageResult>(),
    offset_of!(ImageResult, height),
    size_of::<TextRun>(),
    offset_of!(TextRun, variant),
    size_of::<Request>(),
    offset_of!(Request, runs),
    size_of::<Measurement>(),
    offset_of!(Measurement, baseline),
];

#[unsafe(no_mangle)]
unsafe extern "C" fn abi_probe(
    batch: *const Batch,
    request: &Request,
    input: &Input,
    command: &ScrollCommand,
    output: &mut Measurement,
) -> i32 {
    if !Batch::valid_header(unsafe { batch.cast::<[u32; 2]>().read() }) {
        return 1;
    }
    let batch = unsafe { &*batch };
    let Some((items, bytes)) = (unsafe { batch.contents() }) else {
        return 2;
    };
    let [paragraph, image, retained] = items else {
        return 3;
    };
    if batch.surface != 1
        || batch.root != 1
        || batch.epoch != 0xfeed_beef_1000_0001
        || batch.transaction != 0x1000_0000_0000_0042
        || batch.image_count != 1
        || paragraph.generation != 0xcafe_beef_0000_0002
        || paragraph.layout.scale != 1.5
        || paragraph.style.foreground != 0x1100_aa55
        || paragraph.input_bold != 1
        || paragraph.event_count != -9
        || paragraph.border_styles != [0, 1, 2, 1]
        || paragraph.vertical_radii[3] != 4.5
        || paragraph.filter_count != 7
        || paragraph.z_index != -3
        || paragraph.view_flags != 3
        || paragraph.hit_slop[2] != 6.5
        || paragraph.outline_width != 2.5
        || paragraph.image_blur != 4.25
        || paragraph.input_weight != 600
        || paragraph.input_letter_spacing != 1.25
        || paragraph.mix_blend_mode != 5
        || paragraph.image_fallback_len != 3
        || paragraph.image_method_len != 3
        || paragraph.image_body_len != 2
        || paragraph.image_headers_len != 4
        || paragraph.image_fade_ms != 12.5
        || paragraph.cap_insets[1] != 3.25
        || paragraph.attachment_count != 2
        || paragraph.minimum_font_size != 12.5
        || image.tag != 12
        || retained.keep_image != 1
    {
        return 3;
    }
    let text = "한😃x";
    if bytes != text.as_bytes() || !wire::valid_run(text, paragraph.style) {
        return 4;
    }
    let Some([first, last]) = (unsafe { wire::borrowed(request.runs, request.run_count) }) else {
        return 5;
    };
    if !wire::valid_text(request.style)
        || request.bytes != batch.bytes
        || request.len != batch.len
        || first.end != 3
        || last.end != 8
        || last.decoration_rgba != 0x1234_abcd
        || last.letter_spacing != -0.25
        || request.minimum_font_size != 9.5
        || last.shadow_x != 1.5
        || last.shadow_y != -2.5
        || last.shadow_blur != 3.5
        || last.shadow_rgba != 0x1122_3344
        || last.variant != 0x12
    {
        return 5;
    }
    if !command.replaces(*input)
        || input.epoch != batch.epoch
        || input.generation != paragraph.generation
        || input.tag != paragraph.tag
        || input.pointer_flags != 0x8000_0010
        || input.local_y != -12.5
        || command.x != 100.25
    {
        return 6;
    }
    let result = ImageResult {
        width: image.layout.w as i32,
        height: image.layout.h as i32,
    };
    unsafe { batch.images.write(result) };
    *output = Measurement {
        w: request.max_w,
        h: request.min_h,
        baseline: last.size * request.scale,
    };
    0
}
