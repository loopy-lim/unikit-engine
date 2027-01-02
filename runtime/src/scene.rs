use skia_safe::{
    Canvas, Color, FontMgr, Paint, Point, RRect, Rect,
    textlayout::{
        FontCollection, Paragraph, ParagraphBuilder, ParagraphStyle, TextShadow, TextStyle,
        TypefaceFontProvider,
    },
};
use std::{
    cell::LazyCell,
    collections::HashMap,
    ffi::c_void,
    panic::{AssertUnwindSafe, catch_unwind},
    str,
};

mod wire;
pub(crate) use wire::Input;
#[cfg(test)]
use wire::Layout;
#[cfg(feature = "runtime")]
pub(crate) use wire::ScrollCommand;
use wire::{
    Batch, ImageResult, Measurement, Mutation, Request, Style, TextRun, borrowed, image_updates,
    valid_run, valid_text,
};

fn valid_runs(text: &str, runs: &[TextRun]) -> bool {
    let mut start = 0;
    for r in runs {
        let end = r.end as usize;
        if end <= start
            || !text.is_char_boundary(end)
            || !(r.bold <= 1 || (100..=1000).contains(&r.bold))
            || r.italic > 1
            || r.decoration > 3
            || r.decoration_style > 4
            || !r.letter_spacing.is_finite()
            || (r.font_id != 0 && fonts::alias(r.font_id).is_none())
            || !r.size.is_finite()
            || r.size <= 0.
            || !r.line_height.is_finite()
            || r.line_height < 0.
            || !r.shadow_x.is_finite()
            || !r.shadow_y.is_finite()
            || !r.shadow_blur.is_finite()
            || r.shadow_x.abs() > 4096.
            || r.shadow_y.abs() > 4096.
            || !(0. ..=1024.).contains(&r.shadow_blur)
            || r.variant & !0x03ff_fffe != 0
        {
            return false;
        }
        start = end;
    }
    runs.is_empty() || start == text.len()
}
fn decode_runs(m: &Mutation, bytes: &[u8], text: &str) -> Option<std::sync::Arc<[TextRun]>> {
    let start = m.run_offset as usize;
    let count = m.run_count as usize;
    if m.kind != 2 || count > text.len() || m.style.bold_end != 0 {
        return None;
    }
    let end = start.checked_add(count.checked_mul(size_of::<TextRun>())?)?;
    let payload = bytes.get(start..end)?;
    let runs: std::sync::Arc<[TextRun]> = payload
        .chunks_exact(size_of::<TextRun>())
        .map(|chunk| unsafe { chunk.as_ptr().cast::<TextRun>().read_unaligned() })
        .collect();
    valid_runs(text, &runs).then_some(runs)
}
thread_local! {
    static FONTS: LazyCell<FontCollection> = const { LazyCell::new(|| {
        let mut f=FontCollection::new();
        let path=std::env::var_os("FB_FONT").unwrap_or_else(||"/usr/share/fonts/liberation/LiberationSans-Regular.ttf".into());
        let data=std::fs::read(path).expect("Set FB_FONT to a readable TrueType font");
        let face=FontMgr::custom_empty().expect("FreeType required").new_from_bytes(&data,None).expect("Invalid FB_FONT");
        let mut provider=TypefaceFontProvider::new();
        provider.register_typeface(face,"Desktop");
        let fallback = std::env::var_os("FB_FALLBACK_FONT").unwrap_or_else(|| "/usr/share/fonts/noto/NotoSansSymbols2-Regular.ttf".into());
        if let Ok(bytes) = std::fs::read(fallback)
            && let Some(face) = FontMgr::custom_empty().and_then(|mgr| mgr.new_from_bytes(&bytes, None))
        {
            provider.register_typeface(face,"Symbols");
        }
        for (key, default, family) in [("FB_BOLD_FONT", "/usr/share/fonts/liberation/LiberationSans-Bold.ttf", "Desktop"), ("FB_EMOJI_FONT", "/usr/share/fonts/noto/NotoColorEmoji.ttf", "Emoji"), ("FB_SYMBOL_FONT", "/usr/share/fonts/noto/NotoSansSymbols-Regular.ttf", "ExtraSymbols"), ("FB_CJK_FONT", "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc", "CJK")] {
            if let Ok(bytes) = std::fs::read(std::env::var_os(key).unwrap_or_else(|| default.into()))
                && let Some(face) = FontMgr::custom_empty().and_then(|mgr| mgr.new_from_bytes(&bytes,None)) {
                provider.register_typeface(face,family);
            }
        }
        fonts::register(&mut provider);
        f.set_default_font_manager(FontMgr::from(provider),"Desktop");
        f
    }) };
}
#[cfg(any(feature = "runtime", test))]
pub(crate) fn reset_paragraph_cache() {
    FONTS.with(|fonts| {
        if let Some(collection) = LazyCell::get(fonts) {
            collection.clone().paragraph_cache_mut().reset();
        }
    });
}
pub(crate) fn fixture_trace() -> bool {
    static TRACE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *TRACE
        .get_or_init(|| std::env::var_os("UNIKIT_DESKTOP_TRACE_FIXTURE").is_some_and(|v| v == "1"))
}
fn color(rgba: u32) -> Color {
    Color::new(rgba.rotate_right(8))
}
fn paragraph(text: &str, s: Style, width: f32) -> Paragraph {
    styled_paragraph(text, s, width, &[], 0, false, 0., f32::INFINITY)
}
fn font_features(variant: u32) -> Vec<String> {
    let mut features = Vec::new();
    if variant == 0 || variant & !0x03ff_fffe != 0 {
        return features;
    }
    for (bit, name) in [
        (1, "smcp"),
        (2, "onum"),
        (3, "lnum"),
        (4, "tnum"),
        (5, "pnum"),
    ] {
        if variant & (1 << bit) != 0 {
            features.push(name.to_string());
        }
    }
    for bit in 6..=25 {
        if variant & (1 << bit) != 0 {
            features.push(format!("ss{:02}", bit - 5));
        }
    }
    features
}
fn styled_paragraph_at(
    text: &str,
    s: Style,
    width: f32,
    runs: &[TextRun],
    max_lines: u32,
    tail: bool,
    font_scale: f32,
    min_font_size: f32,
) -> Paragraph {
    let mut style = TextStyle::new();
    style.set_font_families(&["Desktop", "Symbols", "ExtraSymbols", "Emoji", "CJK"]);
    let base_size = (s.size * font_scale).max(min_font_size);
    style.set_font_size(base_size).set_color(color(s.foreground));
    if s.line_height > 0. {
        style
            .set_height(s.line_height / base_size)
            .set_height_override(true);
    }
    let mut ps = ParagraphStyle::new();
    ps.set_text_style(&style);
    if max_lines > 0 {
        ps.set_max_lines(max_lines as usize);
        if tail {
            ps.set_ellipsis("…");
        }
    }
    use skia_safe::textlayout::{TextAlign, TextDecoration, TextDecorationStyle, TextDirection};
    if s.alignment & 8 != 0 {
        ps.set_text_direction(TextDirection::RTL);
    }
    ps.set_text_align(match s.alignment & 7 {
        1 => TextAlign::Left,
        2 => TextAlign::Center,
        3 => TextAlign::Right,
        4 => TextAlign::Justify,
        6 => TextAlign::End,
        _ => TextAlign::Start,
    });
    let mut b = ParagraphBuilder::new(&ps, FONTS.with(|fonts| FontCollection::clone(fonts)));
    let (start, mut end) = (s.bold_start as usize, s.bold_end as usize);
    for run in runs {
        if let Some(family) = fonts::alias(run.font_id) {
            style.set_font_families(&[
                family,
                "Desktop",
                "Symbols",
                "ExtraSymbols",
                "Emoji",
                "CJK",
            ]);
        } else {
            style.set_font_families(&["Desktop", "Symbols", "ExtraSymbols", "Emoji", "CJK"]);
        }
        let mut decoration = TextDecoration::empty();
        if run.decoration & 1 != 0 {
            decoration |= TextDecoration::UNDERLINE;
        }
        if run.decoration & 2 != 0 {
            decoration |= TextDecoration::LINE_THROUGH;
        }
        style.set_decoration_type(decoration);
        style.set_decoration_color(color(run.decoration_rgba));
        style.set_decoration_style(match run.decoration_style {
            1 => TextDecorationStyle::Double,
            2 => TextDecorationStyle::Dotted,
            3 => TextDecorationStyle::Dashed,
            4 => TextDecorationStyle::Wavy,
            _ => TextDecorationStyle::Solid,
        });
        let size = (run.size * font_scale).max(min_font_size);
        style.reset_shadows();
        if run.shadow_rgba != 0 {
            style.add_shadow(TextShadow::new(
                color(run.shadow_rgba),
                Point::new(run.shadow_x, run.shadow_y),
                f64::from(run.shadow_blur) / 2.0,
            ));
        }
        style.reset_font_features();
        for feature in font_features(run.variant) {
            style.add_font_feature(feature, 1);
        }
        style
            .set_letter_spacing(run.letter_spacing)
            .set_font_size(size)
            .set_color(color(run.rgba))
            .set_font_style(skia_safe::FontStyle::new(
                skia_safe::font_style::Weight::from(if run.bold >= 100 {
                    run.bold as i32
                } else if run.bold == 1 {
                    700
                } else {
                    400
                }),
                skia_safe::font_style::Width::NORMAL,
                if run.italic != 0 {
                    skia_safe::font_style::Slant::Italic
                } else {
                    skia_safe::font_style::Slant::Upright
                },
            ))
            .set_height(run.line_height / size)
            .set_height_override(run.line_height > 0.);
        b.push_style(&style);
        b.add_text(&text[end..run.end as usize]);
        b.pop();
        end = run.end as usize;
    }
    if runs.is_empty() && start < end {
        b.add_text(&text[..start]);
        style.set_font_style(skia_safe::FontStyle::bold());
        b.push_style(&style);
        b.add_text(&text[start..end]);
        b.pop();
    }
    b.add_text(&text[end..]);
    let mut p = b.build();
    p.layout(width);
    if p.unresolved_glyphs().is_some_and(|count| count > 0) {
        crate::diagnostics::line(format_args!(
            "Unresolved glyphs: check FB_FONT and FB_FALLBACK_FONT"
        ));
    }
    p
}
fn paragraph_fits(p: &Paragraph, width: f32, max_height: f32) -> bool {
    !p.did_exceed_max_lines()
        && (!width.is_finite() || p.longest_line() <= width + 0.5)
        && (!max_height.is_finite() || p.height() <= max_height + 0.5)
}
fn styled_paragraph(
    text: &str,
    s: Style,
    width: f32,
    runs: &[TextRun],
    max_lines: u32,
    tail: bool,
    min_font_size: f32,
    max_height: f32,
) -> Paragraph {
    let mut max_size = if s.size.is_finite() { s.size } else { 0. };
    for run in runs {
        if run.size.is_finite() {
            max_size = max_size.max(if run.size > 0. { run.size } else { 14. });
        }
    }
    let full = styled_paragraph_at(text, s, width, runs, max_lines, tail, 1., min_font_size);
    if min_font_size <= 0. || max_size <= min_font_size || paragraph_fits(&full, width, max_height) {
        return full;
    }
    let low_ratio = min_font_size / max_size;
    let lowest = styled_paragraph_at(text, s, width, runs, max_lines, tail, low_ratio, min_font_size);
    if !paragraph_fits(&lowest, width, max_height) {
        return lowest;
    }
    let (mut bottom, mut top) = (low_ratio, 1.);
    let mut best = lowest;
    for _ in 0..10 {
        let mid = (bottom + top) / 2.;
        let candidate = styled_paragraph_at(text, s, width, runs, max_lines, tail, mid, min_font_size);
        if paragraph_fits(&candidate, width, max_height) {
            bottom = mid;
            best = candidate;
        } else {
            top = mid;
        }
    }
    best
}

unsafe fn measure_request(
    req: *const Request,
    consume: impl FnOnce(&Request, &str, &Paragraph) -> i32 + std::panic::UnwindSafe,
) -> i32 {
    if req.is_null() || !req.is_aligned() {
        return 1;
    }
    catch_unwind(|| {
        let r = unsafe { &*req };
        if r.tail_ellipsis > 3
            || !valid_text(r.style)
            || !r.minimum_font_size.is_finite()
            || r.minimum_font_size < 0.
            || r.minimum_font_size > 4096.
            || !r.scale.is_finite()
            || r.scale <= 0.
            || ![(r.min_w, r.max_w), (r.min_h, r.max_h)]
                .iter()
                .all(|&(a, b)| a.is_finite() && a >= 0. && a <= b)
        {
            return 1;
        }
        let Some(bytes) = (unsafe { borrowed(r.bytes, r.len) }) else {
            return 1;
        };
        let Ok(text) = str::from_utf8(bytes) else {
            return 1;
        };
        let Some(runs) = (unsafe { borrowed(r.runs, r.run_count) }) else {
            return 1;
        };
        if !valid_run(text, r.style)
            || (!runs.is_empty() && r.style.bold_end != 0)
            || !valid_runs(text, runs)
        {
            return 1;
        }
        let p = styled_paragraph(
            if text.is_empty() { " " } else { text },
            r.style,
            r.max_w,
            runs,
            r.max_lines,
            r.tail_ellipsis == 1,
            r.minimum_font_size,
            r.max_h,
        );
        consume(r, text, &p)
    })
    .unwrap_or(5)
}
#[unsafe(no_mangle)]
unsafe extern "C" fn fb_measure(req: *const Request, out: *mut Measurement) -> i32 {
    if out.is_null() || !out.is_aligned() {
        return 1;
    }
    let measure = |r: &Request, text: &str, p: &Paragraph| {
        let round = |v: f32| (v * r.scale).ceil() / r.scale;
        let result = Measurement {
            w: if text.is_empty() {
                r.min_w
            } else {
                round(p.longest_line()).clamp(r.min_w, r.max_w)
            },
            h: round(p.height()).clamp(r.min_h, r.max_h),
            baseline: p.alphabetic_baseline(),
        };
        if ![result.w, result.h, result.baseline]
            .iter()
            .all(|v| v.is_finite())
        {
            return 1;
        }
        unsafe { out.write(result) };
        0
    };
    unsafe { measure_request(req, measure) }
}

const MAX_IMAGE_BYTES: usize = 16 * 1024 * 1024;

fn local_image(uri: &str) -> Option<skia_safe::Image> {
    if uri.starts_with("data:") {
        return image::data_image(uri);
    }
    let bundle = std::path::PathBuf::from(std::env::var_os("FB_BUNDLE_PATH")?)
        .canonicalize()
        .ok()?;
    let root = bundle.parent()?.join("assets").canonicalize().ok()?;
    if !root.starts_with(bundle.parent()?) || root == bundle.parent()? {
        return None;
    }
    let path = std::path::Path::new(uri.strip_prefix("file://")?)
        .canonicalize()
        .ok()?;
    if !path.starts_with(root)
        || !path.is_file()
        || path.metadata().ok()?.len() > MAX_IMAGE_BYTES as u64
    {
        return None;
    }
    use std::io::Read;
    let mut data = Vec::new();
    std::fs::File::open(&path)
        .ok()?
        .take(MAX_IMAGE_BYTES as u64 + 1)
        .read_to_end(&mut data)
        .ok()?;
    decode_image(path.extension()?.to_str()?, &data)
}

fn decode_image(extension: &str, data: &[u8]) -> Option<skia_safe::Image> {
    if data.len() > MAX_IMAGE_BYTES {
        return None;
    }
    let still = match extension {
        "png" if data.starts_with(b"\x89PNG\r\n\x1a\n") => None,
        "jpg" | "jpeg" if data.starts_with(b"\xff\xd8\xff") => None,
        "webp" => Some(image::static_webp_size(data, 4096)?),
        "gif" => Some(image::static_gif_size(data, 4096)?),
        _ => return None,
    };
    let image = skia_safe::Image::from_encoded(skia_safe::Data::new_copy(data))?;
    if image.width() > 4096
        || image.height() > 4096
        || still.is_some_and(|(w, h)| (image.width(), image.height()) != (w as i32, h as i32))
    {
        return None;
    }
    image.make_raster_image(None, None)
}
#[unsafe(no_mangle)]
unsafe extern "C" fn fb_image_size(
    uri: *const u8,
    length: u32,
    width: *mut i32,
    height: *mut i32,
) -> i32 {
    if width.is_null() || height.is_null() || !width.is_aligned() || !height.is_aligned() {
        return 1;
    }
    catch_unwind(|| {
        let uri = str::from_utf8(unsafe { borrowed(uri, length) }?).ok()?;
        let image = local_image(uri)?;
        unsafe {
            *width = image.width();
            *height = image.height();
        }
        Some(0)
    })
    .ok()
    .flatten()
    .unwrap_or(1)
}
#[cfg(feature = "runtime")]
mod access;
#[cfg(any(feature = "runtime", test))]
mod action;
#[cfg(any(feature = "runtime", test))]
mod alert;
#[cfg(feature = "runtime")]
pub(crate) use alert::Alert;
mod border;
#[cfg(any(feature = "runtime", test))]
mod damage;
#[cfg(feature = "runtime")]
pub(crate) use damage::Damage;
#[cfg(feature = "runtime")]
mod drop;
#[cfg(feature = "runtime")]
pub(crate) use drop::DropSession;
mod editor;
mod effects;
mod filter;
mod fonts;
mod image;
mod image_cache;
mod lines;
mod navigation;
#[cfg(feature = "runtime")]
mod overlay;
#[cfg(any(feature = "runtime", test))]
mod pan;
#[cfg(feature = "runtime")]
pub(crate) mod remote;
#[cfg(feature = "runtime")]
mod selection;
mod svg;
#[cfg(feature = "runtime")]
pub(crate) use pan::Pan;
#[derive(Clone, Default)]
struct Node {
    #[cfg(any(feature = "runtime", test))]
    paint_revision: u64,
    #[cfg(feature = "runtime")]
    actions: std::sync::Arc<[action::Action]>,
    editor: editor::Editor,
    image: Option<std::sync::Arc<image_cache::Raster>>,
    #[cfg(feature = "runtime")]
    pending_image: Option<(u64, std::sync::Arc<str>)>,
    runs: Option<std::sync::Arc<[TextRun]>>,
    svg: Option<std::sync::Arc<svg::Element>>,
    effects: Option<std::sync::Arc<effects::Effects>>,
    filter: Option<filter::Filter>,
    #[cfg(feature = "runtime")]
    selection: Option<(usize, usize)>,
    placeholder: String,
    role: String,
    label: String,
    value: String,
    focused: bool,
    action_id: u32,
    #[cfg(any(feature = "runtime", test))]
    pull: f32,
    #[cfg(any(feature = "runtime", test))]
    refreshing: bool,
    scroll: f32,
    wheel: Option<navigation::Wheel>,
    pending_offset: Option<f32>,
    offsets: Option<std::sync::Arc<[f32]>>,
    fractional_line: Option<(std::time::Instant, f32)>,
    #[cfg(feature = "runtime")]
    reported_scroll: (f32, f32),
    #[cfg(feature = "runtime")]
    scroll_events: Vec<navigation::ScrollPhase>,
    #[cfg(feature = "runtime")]
    momentum: bool,
    #[cfg(feature = "runtime")]
    wheel_drag: bool,
    #[cfg(any(feature = "runtime", test))]
    indicator_until: Option<std::time::Instant>,
    data: Mutation,
    text: String,
    parent: Option<i32>,
    children: Vec<i32>,
}
impl Node {
    fn paragraph(&self) -> Paragraph {
        let fit_height = if self.data.content_height > 0. {
            self.data.content_height
        } else if self.data.layout.h > 0. {
            self.data.layout.h
        } else {
            f32::INFINITY
        };
        styled_paragraph(
            &self.text,
            self.data.style,
            self.data.style.content_width,
            self.runs.as_deref().unwrap_or_default(),
            self.data.max_lines,
            self.data.tail_ellipsis == 1,
            self.data.minimum_font_size,
            fit_height,
        )
    }
    fn axis(&self, offset: f32) -> (f32, f32) {
        if self.data.horizontal != 0 {
            (offset, 0.)
        } else {
            (0., offset)
        }
    }
    fn matrix(&self) -> skia_safe::Matrix {
        let l = self.data.layout;
        let [a, b, c, d, x, y] = self.data.affine;
        let (a, d) = if self.data.kind == 3 {
            (1., 1.)
        } else {
            (a, d)
        };
        skia_safe::Matrix::from_affine(&[
            a,
            b,
            c,
            d,
            l.x + x + (l.w * (1. - a) - l.h * c) * 0.5,
            l.y + y + (l.h * (1. - d) - l.w * b) * 0.5,
        ])
    }
}
#[derive(Clone, Default)]
pub struct Scene {
    #[cfg(feature = "runtime")]
    overlay: overlay::Overlay,
    #[cfg(feature = "runtime")]
    alerts: std::collections::VecDeque<Alert>,
    #[cfg(feature = "runtime")]
    last_alert_click: Option<(std::time::Instant, (f32, f32))>,
    nodes: HashMap<i32, Node>,
    action_serial: u32,
    images: image_cache::Cache,
    epoch: u64,
    transaction: u64,
    ops: u32,
}
impl Scene {
    pub(crate) fn new(epoch: u64) -> Self {
        Self {
            nodes: HashMap::from([(
                1,
                Node {
                    data: Mutation {
                        tag: 1,
                        kind: 3,
                        generation: epoch,
                        ..Default::default()
                    },
                    ..Default::default()
                },
            )]),
            epoch,
            ..Default::default()
        }
    }
    pub(crate) fn trim_images(&mut self) {
        self.images = image_cache::Cache::default();
    }
    fn apply(&mut self, items: &[Mutation], bytes: &[u8]) -> Option<()> {
        for &m in items {
            if m.generation == 0
                || !(m.tag == 1 && m.kind == 3 && m.op == 16
                    || m.tag > 1 && matches!(m.kind, 1 | 2 | 4..=14))
            {
                return None;
            }
            if m.op != 1 {
                let old = self.nodes.get(&m.tag)?.data;
                if old.generation != m.generation || old.kind != m.kind {
                    return None;
                }
            }
            match m.op {
                1 | 16 => {
                    let l = m.layout;
                    if ![l.x, l.y, l.w, l.h, l.scale, m.style.radius]
                        .iter()
                        .all(|n| n.is_finite())
                        || l.scale <= 0.
                        || l.w < 0.
                        || l.h < 0.
                        || m.style.radius < 0.
                        || m.corners
                            .iter()
                            .chain(&m.border_widths)
                            .chain(&m.vertical_radii)
                            .any(|r| !r.is_finite() || *r < 0.)
                        || m.border_styles.iter().any(|&style| style > 2)
                        || m.selectable > u32::from(m.kind == 2)
                        || (m.svg_len != 0) != matches!(m.kind, 12 | 13)
                        || (m.svg_len == 0 && m.svg_offset != 0)
                        || (m.effects_len == 0 && m.effects_offset != 0)
                        || (matches!(m.kind, 3 | 13 | 14) && m.effects_len != 0)
                        || (m.filter_count == 0 && m.filter_offset != 0)
                        || (m.filter_count != 0 && (m.style.clip == 0 || matches!(m.kind, 3 | 13)))
                        || m.input_flags > if m.kind == 6 { 27 } else { 0 }
                        || m.input_flags & 3 == 3
                        || m.input_flags & 12 == 12
                        || (m.input_flags & 16 != 0 && (m.op != 16 || m.len != 0))
                        || !m.content_height.is_finite()
                        || m.content_height < 0.
                        || !m.minimum_font_size.is_finite()
                        || m.minimum_font_size < 0.
                        || m.minimum_font_size > 4096.
                        || m.accessibility >= 1024
                        || m.overlay_flags
                            > match m.kind {
                                9 => 3,
                                10 | 11 | 14 => 1,
                                _ => 0,
                            }
                        || (m.kind == 14 && !m.style.content_y.is_finite())
                        || (m.kind != 10 && (m.actions_offset != 0 || m.actions_len != 0))
                        || m.screen_hidden > u32::from(m.kind == 8)
                        || m.pointer_events > 3
                        || m.cursor > 35
                        || m.image_mode > 5
                        || m.image_tinted > 1
                        || m.keep_image
                            > u32::from(m.kind == 4 && m.op == 16 && m.len == 0 && m.offset == 0)
                        || (m.kind == 4 && (!m.image_scale.is_finite() || m.image_scale <= 0.))
                        || m.tab_stop > u32::from(matches!(m.kind, 1 | 5 | 6))
                        || m.style.clip > 1
                        || m.scroll_disabled > u32::from(m.kind == 5)
                        || m.horizontal > u32::from(m.kind == 5)
                        || !m.initial_offset.is_finite()
                        || !m.snap_interval.is_finite()
                        || m.snap_interval < 0.
                        || m.snap_mode > 5
                        || m.disable_interval_momentum > u32::from(m.kind == 5)
                        || (m.anchor_from != 0 && m.kind != 5)
                        || (m.autoscroll_threshold != 0 && m.anchor_from == 0)
                        || (m.snap_mode == 5) != (m.snap_count != 0)
                        || m.free_edges > 3
                        || (m.snap_mode != 5 && (m.free_edges != 0 || m.snap_offset != 0))
                        || (m.snap_mode != 0 && m.kind != 5)
                        || (m.snap_interval > 0.) != matches!(m.snap_mode, 1..=3)
                        || !m.affine.iter().all(|x| x.is_finite())
                        || !(0.0..=1.0).contains(&m.opacity)
                        || m.tail_ellipsis > 3
                        || (matches!(m.kind, 2 | 6) && !valid_text(m.style))
                    {
                        return None;
                    }
                    let slice = |offset: u32, len: u32| {
                        let start = offset as usize;
                        bytes.get(start..start.checked_add(len as usize)?)
                    };
                    let text = str::from_utf8(slice(m.offset, m.len)?).ok()?;
                    if matches!(m.kind, 2 | 6) && !valid_run(text, m.style) {
                        return None;
                    }
                    if m.op == 1 && self.nodes.contains_key(&m.tag) {
                        return None;
                    }
                    let field =
                        |offset, len| str::from_utf8(slice(offset, len)?).ok().map(str::to_owned);
                    let n = self.nodes.entry(m.tag).or_default();
                    if m.op == 1 {
                        self.action_serial = self.action_serial.checked_add(1)?;
                        n.action_id = self.action_serial;
                    }
                    n.filter = if m.filter_count == 0 {
                        None
                    } else {
                        Some(filter::decode(bytes, m.filter_offset, m.filter_count)?)
                    };
                    n.effects = if m.effects_len == 0 {
                        None
                    } else {
                        Some(effects::decode(slice(m.effects_offset, m.effects_len)?)?.into())
                    };
                    n.svg = if m.svg_len == 0 {
                        None
                    } else {
                        Some(svg::decode(m.kind, slice(m.svg_offset, m.svg_len)?)?.into())
                    };
                    #[cfg(feature = "runtime")]
                    {
                        if m.selectable == 0 || n.text != text {
                            n.selection = None;
                        }
                        n.paint_revision = self.transaction;
                        if m.kind == 10 {
                            n.actions =
                                action::menu_actions(slice(m.actions_offset, m.actions_len)?)?
                                    .into();
                        }
                    }
                    n.role = field(m.role_offset, m.role_len)?;
                    n.label = field(m.label_offset, m.label_len)?;
                    n.value = field(m.value_offset, m.value_len)?;
                    n.runs = if m.run_count == 0 {
                        None
                    } else {
                        Some(decode_runs(&m, bytes, text)?)
                    };
                    if m.kind == 4 && m.keep_image == 0 {
                        n.image = if text.is_empty() {
                            None
                        } else {
                            self.images.load(text)
                        };
                        #[cfg(feature = "runtime")]
                        {
                            n.pending_image = (n.image.is_none() && remote::permitted(text))
                                .then(|| (self.transaction, text.into()));
                        }
                    }
                    if m.kind == 6 {
                        let start = m.placeholder_offset as usize;
                        n.placeholder =
                            str::from_utf8(bytes.get(start..start + m.placeholder_len as usize)?)
                                .ok()?
                                .to_owned();
                        if m.event_count < 0
                            || text.len() > editor::MAX_INPUT_BYTES
                            || m.input_bold > 1
                            || m.style.bold_start != 0
                            || m.style.bold_end != 0
                            || (m.op == 16 && m.event_count > n.data.event_count)
                        {
                            return None;
                        }
                        if n.data.input_flags & 3 != m.input_flags & 3 {
                            if m.input_flags & 1 == 0 {
                                n.text.retain(|c| {
                                    !matches!(c, '\r' | '\n' | '\u{2028}' | '\u{2029}')
                                });
                            }
                            n.editor = editor::Editor::at(n.text.len());
                        }
                        if m.input_limit == 0 {
                            n.focused = false;
                            n.editor.clear_preedit();
                        }
                        if m.op == 16
                            && (m.event_count < n.data.event_count || m.input_flags & 16 != 0)
                        {
                            n.data = Mutation {
                                event_count: n.data.event_count,
                                ..m
                            };
                            self.ops |= m.op;
                            continue;
                        }
                        if std::env::var_os("FB_TRACE_MOUNT").is_some() {
                            crate::diagnostics::line(format_args!(
                                "TextInput commit count={}",
                                m.event_count
                            ));
                        }
                    }
                    if m.kind == 2 && std::env::var_os("FB_TRACE_MOUNT").is_some() && n.text != text
                    {
                        crate::diagnostics::line(format_args!("Text commit {text:?}"));
                    }
                    if m.kind == 5
                        && (m.op == 1
                            || m.horizontal != n.data.horizontal
                            || m.initial_offset != n.data.initial_offset)
                    {
                        n.pending_offset = Some(m.initial_offset.max(0.));
                        n.wheel = None;
                    }
                    let previous = n.snap_grid();
                    if m.kind == 5 {
                        n.offsets = if m.snap_count == 0 {
                            None
                        } else {
                            Some(navigation::decode_offsets(
                                bytes,
                                m.snap_offset,
                                m.snap_count,
                            )?)
                        };
                    }
                    #[cfg(any(feature = "runtime", test))]
                    if m.kind == 14 && (m.op == 1 || m.overlay_flags != n.data.overlay_flags) {
                        n.refreshing = m.overlay_flags == 1;
                    }
                    n.data = m;
                    if m.kind == 5 {
                        n.update_snap(previous);
                    }
                    if m.kind == 6 {
                        n.set_input_text(text);
                    } else if m.kind != 4 && n.text != text {
                        n.text = text.to_owned();
                    }
                }
                2 => {
                    let n = self.nodes.get(&m.tag)?;
                    if n.parent.is_some() || !n.children.is_empty() {
                        return None;
                    }
                    self.nodes.remove(&m.tag)?;
                }
                4 => {
                    if self.nodes.get(&m.tag)?.parent.is_some() {
                        return None;
                    }
                    let mut a = Some(m.parent);
                    let mut depth = 0;
                    while let Some(t) = a {
                        depth += 1;
                        if t == m.tag || depth > 512 {
                            return None;
                        }
                        a = self.nodes.get(&t)?.parent;
                    }
                    let siblings = &mut self.nodes.get_mut(&m.parent)?.children;
                    if m.index as usize > siblings.len() {
                        return None;
                    }
                    siblings.insert(m.index as usize, m.tag);
                    self.nodes.get_mut(&m.tag)?.parent = Some(m.parent);
                }
                8 => {
                    let siblings = &mut self.nodes.get_mut(&m.parent)?.children;
                    if *siblings.get(m.index as usize)? != m.tag {
                        return None;
                    }
                    siblings.remove(m.index as usize);
                    self.nodes.get_mut(&m.tag)?.parent = None;
                }
                _ => return None,
            }
            self.ops |= m.op;
        }
        if let Some((&tag, _)) = self.nodes.iter().find(|(_, n)| n.focused)
            && !self.can_focus(tag)
        {
            let n = self.nodes.get_mut(&tag)?;
            n.focused = false;
            n.editor.clear_preedit();
        }
        Some(())
    }
    fn visit(&self, tag: i32, canvas: Option<&Canvas>, point: Option<(f32, f32)>) -> Option<i32> {
        let n = &self.nodes[&tag];
        if n.data.kind == 13
            || n.data.screen_hidden != 0
            || (point.is_some() && n.data.pointer_events == 1)
        {
            return None;
        }
        let l = n.data.layout;
        let s = n.data.style;
        let bounds = Rect::from_wh(l.w, l.h);
        let [tr, br, bl] = n.data.corners;
        let horizontal = [s.radius, tr, br, bl];
        let radii = std::array::from_fn(|i| (horizontal[i], n.data.vertical_radii[i]).into());
        let shape = RRect::new_rect_radii(bounds, &radii);
        let matrix = n.matrix();
        let local = if let Some((x, y)) = point {
            let p = matrix.invert()?.map_point((x, y));
            Some((p.x, p.y))
        } else {
            None
        };
        let inside = local.is_some_and(|(x, y)| {
            x >= 0.
                && y >= 0.
                && x < l.w
                && y < l.h
                && [(x, y), (l.w - x, y), (l.w - x, l.h - y), (x, l.h - y)]
                    .into_iter()
                    .zip(shape.radii_ref())
                    .all(|((dx, dy), r)| {
                        dx >= r.x || dy >= r.y || (1. - dx / r.x).hypot(1. - dy / r.y) <= 1.
                    })
        });
        let focused = n.focused;
        #[cfg(feature = "runtime")]
        let focused = focused && !self.has_alert();
        let clip = s.clip == 1 || matches!(n.data.kind, 5 | 12);
        if point.is_some() && clip && !inside {
            return None;
        }
        if let Some(c) = canvas {
            c.save();
            c.concat(&matrix);
            if let Some(filter) = &n.filter {
                if !filter.shadow {
                    c.clip_rrect(shape, None, true);
                }
                let mut layer = Paint::default();
                layer
                    .set_image_filter(filter.image.clone())
                    .set_alpha_f(n.data.opacity);
                c.save_layer(&skia_safe::canvas::SaveLayerRec::default().paint(&layer));
            } else if tag != 1 && n.data.opacity < 1. {
                c.save_layer_alpha_f(None, n.data.opacity);
            }
            let mut paint = Paint::default();
            let (pixels, aligned) = c.local_to_device_as_3x3().map_rect(bounds);
            let antialias =
                !shape.is_rect() || !aligned || pixels.width() < 1. || pixels.height() < 1.;
            paint
                .set_anti_alias(antialias)
                .set_color(color(s.background));
            if let Some(effects) = &n.effects {
                effects.draw_outer(c, shape);
            }
            c.draw_rrect(shape, &paint);
            if let Some(effects) = &n.effects {
                effects.draw_inner(c, shape);
            }
            if clip {
                c.clip_rrect(shape, None, antialias);
            }
            if let Some(image) = &n.image {
                c.save();
                if !clip {
                    c.clip_rrect(shape, None, antialias);
                }
                n.draw_image(c, &image.pixels, bounds);
                c.restore();
            }
            if n.data.border_widths != [0.; 4] {
                n.draw_border(c, shape, antialias, clip);
            }
            c.translate(n.axis(-n.scroll));
            if n.data.kind == 12 {
                self.draw_svg(tag, c, bounds);
            } else if n.data.kind == 2 {
                let paragraph = n.paragraph();
                #[cfg(feature = "runtime")]
                n.draw_selection(c, &paragraph);
                paragraph.paint(c, (s.content_x, s.content_y));
            } else if n.data.kind == 6 {
                n.draw_input(c, bounds, focused);
            } else if n.data.kind == 7 {
                static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
                let angle = START
                    .get_or_init(std::time::Instant::now)
                    .elapsed()
                    .as_secs_f32()
                    * 360.;
                paint
                    .set_color(color(s.foreground))
                    .set_stroke(true)
                    .set_stroke_width(2.);
                c.draw_arc(bounds.with_inset((1., 1.)), angle, 270., false, &paint);
            }
        }
        let (dx, dy) = n.axis(n.scroll);
        let local = local.map(|(x, y)| (x + dx, y + dy));
        if point.is_some() && n.data.pointer_events == 3 {
            return (inside && tag != 1).then_some(tag);
        }
        let children = if n.data.kind == 12 {
            0
        } else {
            n.children.len()
        };
        for i in 0..children {
            let index = if point.is_some() {
                n.children.len() - 1 - i
            } else {
                i
            };
            if matches!(self.nodes[&n.children[index]].data.kind, 9 | 14) {
                continue;
            }
            if let Some(hit) = self.visit(n.children[index], canvas, local) {
                return Some(hit);
            }
        }
        if let Some(c) = canvas {
            if n.scroll != 0. {
                c.translate(n.axis(n.scroll));
            }
            #[cfg(feature = "runtime")]
            if n.data.kind == 5 {
                self.draw_refresh(tag, c);
            }
            #[cfg(feature = "runtime")]
            if n.indicator_until.is_some() && n.data.indicator_rgba != 0 {
                self.draw_indicator(tag, c);
            }
            if focused && matches!(n.data.kind, 1 | 5) {
                let mut ring = Paint::default();
                ring.set_anti_alias(true)
                    .set_stroke(true)
                    .set_stroke_width(2.)
                    .set_color(Color::from_rgb(38, 112, 240));
                c.draw_rrect(shape.with_inset((1., 1.)), &ring);
            }
            if n.filter.is_some() || (tag != 1 && n.data.opacity < 1.) {
                c.restore();
            }
            c.restore();
        }
        (inside && tag != 1 && n.data.pointer_events != 2).then_some(tag)
    }
    #[cfg(feature = "runtime")]
    pub(crate) fn motion(&mut self, id: u32) -> Result<u32, &'static str> {
        unsafe extern "C" {
            fn fb_motion_frame(id: u32, context: *mut c_void, tag: *mut i32) -> i32;
        }
        let previous = self.transaction;
        let mut frame = Probe {
            scene: std::mem::take(self),
            ..Default::default()
        };
        let mut tag = 0;
        let status = unsafe { fb_motion_frame(id, (&raw mut frame).cast(), &mut tag) };
        *self = frame.scene;
        if status == 0 && tag == 0 && std::env::var("FB_FRAME_PROBE").as_deref() == Ok("Slide") {
            let mut markers = self
                .nodes
                .values()
                .filter(|n| n.data.style.background == 0x57d9b1ff);
            let marker = markers.next().ok_or("missing animated view")?;
            let x = marker.data.layout.x;
            if markers.next().is_some() || !(39.0..=361.0).contains(&x) {
                return Err("invalid animated layout");
            }
            crate::diagnostics::line(format_args!(
                "SLIDE {id} {} {} {x}",
                self.transaction, marker.data.tag
            ));
            return Ok(x.round() as u32);
        }
        if status != 0 || self.transaction != previous + 1 {
            return Err("Fabric frame mismatch");
        }
        let x = self.nodes.get(&tag).ok_or("missing marker")?.data.layout.x;
        crate::diagnostics::line(format_args!("FABRIC {id} {} {tag} {x}", self.transaction));
        Ok(x as u32)
    }
    pub fn draw(&self, c: &Canvas) {
        c.clear(Color::WHITE);
        self.visit(1, Some(c), None);
        #[cfg(feature = "runtime")]
        self.draw_overlays(c);
    }
    fn scroll_sign(&self, tag: i32) -> f32 {
        let node = &self.nodes[&tag];
        let mut axis = node.matrix().map_vector(node.axis(1.));
        let mut parent = node.parent;
        while let Some(id) = parent.filter(|&id| id != 1) {
            let node = &self.nodes[&id];
            axis = node.matrix().map_vector(axis);
            parent = node.parent;
        }
        let projection = if node.data.horizontal == 0 {
            axis.y
        } else {
            axis.x
        };
        if projection < -0.00001 { -1. } else { 1. }
    }
    pub(crate) fn scroll(
        &mut self,
        x: f32,
        y: f32,
        delta: (f32, f32),
        smooth: bool,
    ) -> Option<f32> {
        if !delta.0.is_finite() || !delta.1.is_finite() {
            return None;
        }
        let mut target = self.hit(x, y);
        let mut residual = [-delta.1, -delta.0];
        let mut changed = None;
        while let Some(tag) = target {
            let n = &self.nodes[&tag];
            if n.data.kind == 9 {
                break;
            }
            target = n.parent;
            #[cfg(feature = "runtime")]
            if n.data.kind == 6 {
                if let Some(after) = self.nodes.get_mut(&tag)?.scroll_input(&mut residual[0]) {
                    changed = Some(after);
                }
                continue;
            }
            if n.data.kind != 5 || n.data.scroll_disabled != 0 {
                continue;
            }
            let remaining = &mut residual[n.data.horizontal as usize];
            if remaining.abs() < 0.001 {
                continue;
            }
            let sign = self.scroll_sign(tag);
            let mut amount = *remaining * sign;
            let limit = self.scroll_limit(tag);
            let snap = n.snap_grid();
            let node = self.nodes.get_mut(&tag)?;
            let pulse = node.wheel.filter(|w| w.is_pulse());
            let before = if smooth {
                node.wheel.map_or(node.scroll, |w| w.target)
            } else {
                pulse.map_or(node.scroll, |w| w.target)
            };
            let fractional = smooth && snap.is_some() && amount.abs() < 48.;
            if fractional && (before + amount).clamp(0., limit) != before {
                if !node.accumulate_line(amount) {
                    *remaining = 0.;
                    continue;
                }
                amount = amount.signum() * 48.;
            } else {
                node.fractional_line = None;
                if smooth && snap.is_some() && pulse.is_some_and(|w| w.same_pulse(amount)) {
                    *remaining = 0.;
                    continue;
                }
            }
            let offset = match &snap {
                Some(grid) if smooth => grid.next(before, amount, limit),
                _ => (before + amount).clamp(0., limit),
            };
            if offset != before {
                #[cfg(feature = "runtime")]
                if smooth && !node.wheel_drag {
                    node.scroll_events
                        .push(navigation::ScrollPhase::Begin(node.scroll));
                    node.wheel_drag = true;
                }
                node.wheel = None;
                node.pending_offset = None;
                if smooth {
                    node.wheel = Some(if snap.is_some() {
                        navigation::Wheel::pulse(node.scroll, offset, amount)
                    } else {
                        navigation::Wheel::new(node.scroll, offset)
                    });
                } else {
                    node.scroll = offset;
                    if let Some(grid) = &snap {
                        node.wheel = grid.settle(offset, limit);
                    }
                }
                changed = Some(offset);
                if smooth && snap.is_some() {
                    *remaining = 0.;
                } else {
                    *remaining -= (offset - before) * sign;
                }
            }
        }
        changed
    }
    fn scroll_limit(&self, tag: i32) -> f32 {
        let (w, h) = self.content_size(tag);
        let d = self.nodes[&tag].data;
        if d.horizontal != 0 {
            (w - d.layout.w).max(0.)
        } else {
            (h - d.layout.h).max(0.)
        }
    }
    pub fn hit(&self, x: f32, y: f32) -> Option<i32> {
        #[cfg(feature = "runtime")]
        if let Some(hit) = self.overlay_hit(x, y) {
            return hit;
        }
        self.visit(1, None, Some((x, y)))
    }
}
impl Scene {
    fn mounted(&self, tag: i32) -> bool {
        self.in_tree(tag, false)
    }
    fn attached(&self, tag: i32) -> bool {
        self.in_tree(tag, true)
    }
    fn in_tree(&self, mut tag: i32, visible: bool) -> bool {
        while tag != 1 {
            let Some(parent) = self
                .nodes
                .get(&tag)
                .filter(|n| !visible || n.data.screen_hidden == 0)
                .and_then(|n| n.parent)
            else {
                return false;
            };
            tag = parent;
        }
        true
    }
    pub(crate) fn input(&self, tag: i32, x: f32, y: f32) -> Option<Input> {
        let mut local_x = x;
        let mut local_y = y;
        let n = self.nodes.get(&tag)?;
        let mut path = vec![n];
        while let Some(parent) = path.last()?.parent {
            path.push(self.nodes.get(&parent)?);
        }
        if path.last()?.data.tag != 1 || path.iter().any(|node| node.data.screen_hidden != 0) {
            return None;
        }
        for node in path.into_iter().rev() {
            if node.data.kind == 9 {
                local_x = x;
                local_y = y;
                continue;
            }
            let p = node.matrix().invert()?.map_point((local_x, local_y));
            let (dx, dy) = node.axis(node.scroll);
            local_x = p.x + dx;
            local_y = p.y + dy;
        }
        Some(Input {
            surface: 1,
            tag,
            epoch: self.epoch,
            generation: n.data.generation,
            time_ns: 0,
            phase: 1,
            pointer_flags: 0,
            x,
            y,
            local_x,
            local_y,
        })
    }
    #[cfg(feature = "runtime")]
    pub(crate) fn mouse_input(
        &self,
        x: f32,
        y: f32,
        modifiers: winit::keyboard::ModifiersState,
        pressed: bool,
    ) -> Option<Input> {
        let tag = self.hit(x, y)?;
        Some(self.pointer(self.input(tag, x, y)?, modifiers, pressed))
    }
    #[cfg(feature = "runtime")]
    pub(crate) fn pointer(
        &self,
        mut input: Input,
        modifiers: winit::keyboard::ModifiersState,
        pressed: bool,
    ) -> Input {
        let node = &self.nodes[&input.tag];
        let (dx, dy) = node.axis(node.scroll);
        input.local_x -= dx;
        input.local_y -= dy;
        input.pointer_flags = u32::from(modifiers.shift_key())
            | u32::from(modifiers.control_key()) << 1
            | u32::from(modifiers.alt_key()) << 2
            | u32::from(modifiers.super_key()) << 3
            | u32::from(pressed) << 4;
        input
    }
    #[cfg(feature = "runtime")]
    pub(crate) fn hover_path(&self, input: Input, path: &mut Vec<Input>) {
        path.clear();
        let mut parent = self.nodes[&input.tag].parent;
        while let Some(tag) = parent.filter(|&tag| tag != 1) {
            let n = &self.nodes[&tag];
            path.push(Input {
                tag,
                generation: n.data.generation,
                ..input
            });
            parent = n.parent;
        }
    }
    #[cfg(any(feature = "runtime", test))]
    fn spinner_active(&self, tag: i32) -> bool {
        let n = &self.nodes[&tag];
        (n.data.kind == 7 && n.data.style.foreground != 0)
            || (n.data.kind == 14
                && n.refreshing
                && n.parent
                    .is_some_and(|p| self.refresh_control(p) == Some(tag)))
    }
    #[cfg(feature = "runtime")]
    pub(crate) fn has_spinner(&self) -> bool {
        self.nodes
            .keys()
            .any(|&tag| self.spinner_active(tag) && self.attached(tag))
    }
    #[cfg(feature = "runtime")]
    fn target_event(&self, tag: i32, phase: u32) -> Input {
        Input {
            surface: 1,
            tag,
            epoch: self.epoch,
            generation: self.nodes[&tag].data.generation,
            phase,
            pointer_flags: 0,
            time_ns: 0,
            x: 0.,
            y: 0.,
            local_x: 0.,
            local_y: 0.,
        }
    }
    #[cfg(feature = "runtime")]
    fn notify_edit(&self, tag: i32, phase: u32) -> Result<(), &'static str> {
        let n = &self.nodes[&tag];
        self.send_edit(tag, phase, &n.text, n.editor.selection(&n.text))
    }
    #[cfg(feature = "runtime")]
    fn send_edit(
        &self,
        tag: i32,
        phase: u32,
        text: &str,
        (start, cursor): (i32, i32),
    ) -> Result<(), &'static str> {
        unsafe extern "C" {
            fn fb_dispatch_edit(
                input: *const Input,
                bytes: *const u8,
                len: u32,
                count: i32,
                start: i32,
                end: i32,
            ) -> i32;
        }
        let n = &self.nodes[&tag];
        let input = self.target_event(tag, phase);
        if unsafe {
            fb_dispatch_edit(
                &input,
                text.as_ptr(),
                text.len() as u32,
                n.data.event_count,
                start,
                cursor,
            )
        } != 0
        {
            return Err("Text input queue closed");
        }
        if fixture_trace() && n.data.input_flags & 2 == 0 {
            crate::diagnostics::line(format_args!(
                "Edit phase={phase} count={} cursor={cursor}",
                n.data.event_count
            ));
        }
        Ok(())
    }
    #[cfg(feature = "runtime")]
    pub(crate) fn focus(&mut self, hit: Option<i32>) -> Result<bool, &'static str> {
        let next = hit.filter(|tag| {
            self.nodes.get(tag).is_some_and(|n| n.data.kind == 6) && self.can_focus(*tag)
        });
        self.set_focus(next)
    }
    #[cfg(feature = "runtime")]
    fn set_focus(&mut self, next: Option<i32>) -> Result<bool, &'static str> {
        let old = self
            .nodes
            .iter()
            .find_map(|(&tag, n)| n.focused.then_some(tag));
        if next == old {
            return Ok(false);
        }
        if let Some(tag) = old {
            let n = self.nodes.get_mut(&tag).unwrap();
            n.focused = false;
            n.editor.clear_preedit();
            self.notify_focus(tag, false)?;
        }
        if let Some(tag) = next {
            self.clear_selection(None);
            self.nodes.get_mut(&tag).unwrap().focused = true;
            self.notify_focus(tag, true)?;
        }
        Ok(true)
    }
    pub(crate) fn current(&self, input: Input) -> bool {
        self.epoch == input.epoch
            && self
                .nodes
                .get(&input.tag)
                .is_some_and(|n| n.data.generation == input.generation && self.attached(input.tag))
    }
    pub(crate) fn related(&self, tag: i32, hit: Option<i32>) -> bool {
        let Some(other) = hit else { return false };
        tag == other
            || self
                .nodes
                .get(&tag)
                .is_some_and(|n| n.data.kind == 2 && n.parent == hit)
            || self
                .nodes
                .get(&other)
                .is_some_and(|n| n.data.kind == 2 && n.parent == Some(tag))
    }
    fn verify_grid(&self) -> Option<()> {
        let mut seen = [false; 100];
        for t in self.nodes.values().filter(|n| n.data.kind == 2) {
            let i: usize = t.text.strip_prefix("Fabric item ")?.parse().ok()?;
            if *seen.get(i)? {
                return None;
            }
            seen[i] = true;
            let cell = self.nodes.get(&t.parent?)?.data;
            let l = cell.layout;
            let text = paragraph(&t.text, t.data.style, t.data.layout.w);
            if cell.kind != 1
                || (l.x, l.y, l.w, l.h)
                    != ((4 + i % 10 * 80) as f32, (4 + i / 10 * 60) as f32, 72., 52.)
                || (cell.style.radius, cell.style.clip) != (10., 1)
                || text.line_number() != 2
                || text.height().ceil() != t.data.layout.h
                || self.hit(l.x + 10., l.y + 10.) != Some(t.data.tag)
                || self.hit(l.x + 1., l.y + 1.) == Some(cell.tag)
                || self.hit(l.x + 73., l.y + 10.) == Some(t.data.tag)
            {
                return None;
            }
        }
        if !seen.into_iter().all(|v| v) {
            return None;
        }
        crate::diagnostics::line(format_args!("Validated 100 View + 100 Paragraph layouts"));
        Some(())
    }
    pub(crate) fn label(&self) -> &str {
        self.nodes
            .values()
            .filter(|n| n.data.kind == 2)
            .map(|n| n.text.as_str())
            .min()
            .unwrap_or("")
    }
    pub(crate) fn empty(&self) -> bool {
        self.nodes.len() == 1
    }
    fn image_results(&self, items: &[Mutation]) -> Vec<ImageResult> {
        image_updates(items)
            .map(|item| {
                let Some(node) = self
                    .nodes
                    .get(&item.tag)
                    .filter(|n| n.data.generation == item.generation)
                else {
                    return ImageResult {
                        width: -1,
                        height: -1,
                    };
                };
                #[cfg(feature = "runtime")]
                if node.pending_image.is_some() {
                    return ImageResult {
                        width: -2,
                        height: -2,
                    };
                }
                match &node.image {
                    Some(image) => ImageResult {
                        width: image.pixels.width(),
                        height: image.pixels.height(),
                    },
                    None => ImageResult {
                        width: 0,
                        height: 0,
                    },
                }
            })
            .collect()
    }
    fn commit(
        &mut self,
        epoch: u64,
        transaction: u64,
        items: &[Mutation],
        bytes: &[u8],
    ) -> Option<()> {
        let mut next = if self.epoch == epoch && self.transaction < transaction {
            self.clone()
        } else if self.empty() && self.epoch.checked_add(1) == Some(epoch) && transaction == 1 {
            Self::new(epoch)
        } else {
            return None;
        };
        next.transaction = transaction;
        next.apply(items, bytes)?;
        let scrollers: Vec<_> = next
            .nodes
            .iter()
            .filter_map(|(&tag, n)| {
                (n.data.kind == 5
                    && (n.data.anchor_from != 0
                        || n.pending_offset.is_some()
                        || n.scroll > 0.
                        || n.wheel.is_some()))
                .then_some(tag)
            })
            .collect();
        for tag in scrollers {
            let limit = next.scroll_limit(tag);
            let attached = next.attached(tag);
            if next.nodes[&tag].data.anchor_from != 0 && self.epoch == next.epoch {
                next.maintain_anchor(self, tag, limit);
            }
            let node = next.nodes.get_mut(&tag)?;
            node.constrain_scroll(limit, attached);
        }
        if next.empty() {
            next.trim_images();
        } else if self.epoch == next.epoch {
            next.retire_displaced_actions(self)?;
        }
        if !next.empty() && std::env::var_os("FB_VERIFY_GRID").is_some() {
            next.verify_grid()?;
        }
        crate::diagnostics::line(format_args!(
            "Fabric epoch={epoch} tx={transaction} mutations={} nodes={} ops={:#x} thread={:?}",
            items.len(),
            next.nodes.len() - 1,
            next.ops,
            std::thread::current().id()
        ));
        *self = next;
        Some(())
    }
}
#[cfg(feature = "runtime")]
pub(crate) struct Update {
    epoch: u64,
    transaction: u64,
    items: Vec<Mutation>,
    bytes: Vec<u8>,
    done: std::sync::mpsc::SyncSender<Option<Vec<ImageResult>>>,
}
#[cfg(feature = "runtime")]
impl Update {
    pub(crate) fn mount(self, scene: &mut Scene) -> bool {
        let previous = scene.focused_ref().filter(|_| self.epoch == scene.epoch);
        let generation = previous.map(|focus| scene.nodes[&focus.tag].data.generation);
        let ok = scene
            .commit(self.epoch, self.transaction, &self.items, &self.bytes)
            .is_some();
        if self
            .done
            .send(ok.then(|| scene.image_results(&self.items)))
            .is_err()
            || !ok
        {
            return false;
        }
        if let Some(focus) = previous
            && scene
                .nodes
                .get(&focus.tag)
                .is_some_and(|n| !n.focused && Some(n.data.generation) == generation)
            && scene.notify_focus(focus.tag, false).is_err()
        {
            return false;
        }
        scene.reconcile_overlays(previous).is_ok()
    }
}
#[derive(Default)]
struct Probe {
    scene: Scene,
    frames: Vec<Scene>,
    #[cfg(feature = "runtime")]
    window: Option<crate::window::Live>,
}
#[unsafe(no_mangle)]
unsafe extern "C" fn fb_mount(ctx: *mut c_void, b: *const Batch) -> i32 {
    if ctx.is_null() || !ctx.cast::<Probe>().is_aligned() || b.is_null() || !b.is_aligned() {
        return 1;
    }
    catch_unwind(AssertUnwindSafe(|| {
        let header = unsafe { b.cast::<[u32; 2]>().read() };
        if !Batch::valid_header(header) {
            return 1;
        }
        let b = unsafe { &*b };
        let host = unsafe { &mut *ctx.cast::<Probe>() };
        if b.surface != 1
            || b.root != 1
            || b.epoch != host.scene.epoch
            || b.transaction <= host.scene.transaction
        {
            return 1;
        }
        let Some((items, bytes)) = (unsafe { b.contents() }) else {
            return 1;
        };
        let finish = |results: Vec<ImageResult>| {
            if !results.is_empty() {
                unsafe { std::ptr::copy_nonoverlapping(results.as_ptr(), b.images, results.len()) };
            }
            0
        };
        #[cfg(feature = "runtime")]
        if let Some(w) = &mut host.window {
            let (done, ack) = std::sync::mpsc::sync_channel(1);
            let update = Update {
                epoch: b.epoch,
                transaction: b.transaction,
                items: items.to_vec(),
                bytes: bytes.to_vec(),
                done,
            };
            if w.send(update).is_err() {
                return 5;
            }
            let Ok(Some(results)) = ack.recv_timeout(std::time::Duration::from_secs(5)) else {
                return 5;
            };
            host.scene.transaction = b.transaction;
            return finish(results);
        }
        if host
            .scene
            .commit(b.epoch, b.transaction, items, bytes)
            .is_none()
        {
            return 5;
        }
        host.frames.push(host.scene.clone());
        finish(host.scene.image_results(items))
    }))
    .unwrap_or(5)
}
unsafe extern "C" {
    fn fb_run_layout_probe(ctx: *mut c_void, epoch: u64) -> i32;
}
pub fn layout_probe(epoch: u64) -> Result<Vec<Scene>, String> {
    let mut p = Probe {
        scene: Scene::new(epoch),
        ..Default::default()
    };
    let status = unsafe { fb_run_layout_probe((&raw mut p).cast(), epoch) };
    if status != 0 || p.scene.nodes.len() != 1 || p.scene.ops != 31 || p.frames.len() != 3 {
        return Err(format!(
            "Probe failed: status={status}, frames={}, ops={}",
            p.frames.len(),
            p.scene.ops
        ));
    }
    Ok(p.frames)
}
#[cfg(feature = "runtime")]
#[unsafe(no_mangle)]
unsafe extern "C" fn fb_open_window(
    ctx: *mut c_void,
    initial: *mut crate::window::Viewport,
) -> i32 {
    if ctx.is_null()
        || !ctx.cast::<Probe>().is_aligned()
        || initial.is_null()
        || !initial.is_aligned()
    {
        return 1;
    }
    catch_unwind(AssertUnwindSafe(|| {
        let host = unsafe { &mut *ctx.cast::<Probe>() };
        let Some(viewport) = host.window.as_mut().and_then(|w| w.open().ok()) else {
            return 2;
        };
        unsafe { initial.write(viewport) };
        0
    }))
    .unwrap_or(3)
}
#[cfg(feature = "runtime")]
pub(crate) struct TextCommand {
    epoch: u64,
    generation: u64,
    tag: i32,
    count: i32,
    start: i32,
    end: i32,
    value: Option<String>,
}
#[cfg(feature = "runtime")]
#[unsafe(no_mangle)]
unsafe extern "C" fn fb_set_refreshing(
    ctx: *mut c_void,
    epoch: u64,
    generation: u64,
    tag: i32,
    refreshing: u32,
) -> i32 {
    if ctx.is_null()
        || !ctx.cast::<Probe>().is_aligned()
        || tag <= 1
        || generation == 0
        || refreshing > 1
    {
        return 1;
    }
    catch_unwind(AssertUnwindSafe(|| {
        let host = unsafe { &*ctx.cast::<Probe>() };
        if epoch != host.scene.epoch {
            return 1;
        }
        if host
            .window
            .as_ref()
            .is_some_and(|w| w.set_refreshing(epoch, generation, tag, refreshing != 0))
        {
            0
        } else {
            2
        }
    }))
    .unwrap_or(3)
}
#[cfg(feature = "runtime")]
#[unsafe(no_mangle)]
unsafe extern "C" fn fb_set_text(
    ctx: *mut c_void,
    epoch: u64,
    generation: u64,
    tag: i32,
    count: i32,
    start: i32,
    end: i32,
    text: *const u8,
    length: u32,
) -> i32 {
    if ctx.is_null()
        || !ctx.cast::<Probe>().is_aligned()
        || tag <= 1
        || generation == 0
        || count < 0
        || length as usize > editor::MAX_INPUT_BYTES
        || start < -1
        || end < -1
    {
        return 1;
    }
    catch_unwind(AssertUnwindSafe(|| {
        let host = unsafe { &*ctx.cast::<Probe>() };
        if epoch != host.scene.epoch {
            return 1;
        }
        let Some(bytes) = (unsafe { borrowed(text, length) }) else {
            return 1;
        };
        let Ok(value) = str::from_utf8(bytes) else {
            return 1;
        };
        let command = TextCommand {
            epoch,
            generation,
            tag,
            count,
            start,
            end,
            value: (!text.is_null()).then(|| value.to_owned()),
        };
        if host.window.as_ref().is_some_and(|w| w.set_text(command)) {
            0
        } else {
            2
        }
    }))
    .unwrap_or(3)
}
#[cfg(feature = "runtime")]
#[unsafe(no_mangle)]
unsafe extern "C" fn fb_scroll_to(ctx: *mut c_void, command: *const ScrollCommand) -> i32 {
    if ctx.is_null()
        || !ctx.cast::<Probe>().is_aligned()
        || command.is_null()
        || !command.is_aligned()
    {
        return 1;
    }
    catch_unwind(AssertUnwindSafe(|| {
        let host = unsafe { &*ctx.cast::<Probe>() };
        let command = unsafe { *command };
        if command.tag <= 1
            || command.epoch != host.scene.epoch
            || command.generation == 0
            || command.action > 2
            || command.animated > 1
            || !command.x.is_finite()
            || !command.y.is_finite()
        {
            return 1;
        }
        if host.window.as_ref().is_some_and(|w| w.scroll_to(command)) {
            0
        } else {
            2
        }
    }))
    .unwrap_or(3)
}
#[cfg(feature = "runtime")]
#[unsafe(no_mangle)]
unsafe extern "C" fn fb_layout_ready(ctx: *mut c_void) -> i32 {
    if ctx.is_null() || !ctx.cast::<Probe>().is_aligned() {
        return 1;
    }
    catch_unwind(AssertUnwindSafe(|| {
        let host = unsafe { &*ctx.cast::<Probe>() };
        if host.window.as_ref().is_some_and(|w| w.layout_ready()) {
            0
        } else {
            2
        }
    }))
    .unwrap_or(3)
}
#[cfg(feature = "runtime")]
#[unsafe(no_mangle)]
unsafe extern "C" fn fb_request_redraw(ctx: *mut c_void, epoch: u64) -> i32 {
    if ctx.is_null() || !ctx.cast::<Probe>().is_aligned() {
        return 1;
    }
    catch_unwind(AssertUnwindSafe(|| {
        let p = unsafe { &*ctx.cast::<Probe>() };
        if p.scene.epoch == epoch && p.window.as_ref().is_some_and(|w| w.request_redraw(epoch)) {
            0
        } else {
            2
        }
    }))
    .unwrap_or(3)
}
#[cfg(feature = "runtime")]
#[unsafe(no_mangle)]
unsafe extern "C" fn fb_reset_scene(ctx: *mut c_void, epoch: u64) -> i32 {
    if ctx.is_null() || !ctx.cast::<Probe>().is_aligned() {
        return 1;
    }
    catch_unwind(AssertUnwindSafe(|| {
        let p = unsafe { &mut *ctx.cast::<Probe>() };
        if p.scene.nodes.len() != 1 || p.scene.epoch.checked_add(1) != Some(epoch) {
            return 2;
        }
        if p.window.as_ref().is_some_and(|w| !w.reset_surface()) {
            return 3;
        }
        reset_paragraph_cache();
        p.scene = Scene::new(epoch);
        0
    }))
    .unwrap_or(5)
}
#[cfg(feature = "runtime")]
pub fn run_rn() -> i32 {
    use std::{
        ffi::{CString, c_char},
        os::unix::ffi::OsStrExt,
    };
    unsafe extern "C" {
        fn fb_set_desktop_context(ctx: *mut c_void) -> i32;
        fn fb_static_run(argc: i32, argv: *const *const c_char) -> i32;
    }
    let mut args: Vec<_> = std::env::args_os()
        .map(|x| CString::new(x.as_bytes()).unwrap().into_raw().cast_const())
        .collect();
    let argc = i32::try_from(args.len()).unwrap();
    args.push(std::ptr::null());
    let mut p = Probe {
        scene: Scene::new(1),
        window: Some(crate::window::Live::default()),
        ..Default::default()
    };
    if unsafe { fb_set_desktop_context((&raw mut p).cast()) } != 0 {
        return 2;
    }
    let status = unsafe { fb_static_run(argc, args.leak().as_ptr()) };
    if unsafe { fb_set_desktop_context(std::ptr::null_mut()) } != 0 {
        return 2;
    }
    let shown = p.window.take().is_some_and(|w| w.finish());
    if status == 0 && (!shown || p.scene.nodes.len() != 1) {
        return 5;
    }
    status
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn surface_reset_clears_paragraphs_without_loading_or_replacing_fonts() {
        std::thread::spawn(|| {
            reset_paragraph_cache();
            FONTS.with(|fonts| assert!(LazyCell::get(fonts).is_none()));
            let mut collection = FONTS.with(|fonts| FontCollection::clone(fonts));
            let layout = || {
                let style = Style {
                    size: 18.,
                    ..Style::default()
                };
                paragraph("Surface text", style, 320.).longest_line()
            };
            let width = layout();
            assert!(width > 0.);
            assert_eq!(collection.paragraph_cache_mut().count(), 1);
            reset_paragraph_cache();
            assert_eq!(collection.paragraph_cache_mut().count(), 0);
            assert_eq!(layout(), width);
            assert_eq!(collection.paragraph_cache_mut().count(), 1);
        })
        .join()
        .unwrap();
    }
    #[test]
    fn mounted_images_share_rasters_but_not_failed_batches() {
        let uri = b"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
        let first = Mutation {
            op: 1,
            tag: 2,
            kind: 4,
            generation: 1,
            opacity: 1.,
            image_scale: 1.,
            layout: Layout {
                scale: 1.,
                ..Default::default()
            },
            len: uri.len() as u32,
            ..Default::default()
        };
        let second = Mutation { tag: 3, ..first };
        let items = [first, second];
        let mut p = Probe {
            scene: Scene::new(1),
            ..Default::default()
        };
        let mut results = [ImageResult {
            width: -1,
            height: -1,
        }; 2];
        let mut batch = Batch {
            version: 24,
            size: size_of::<Batch>() as u32,
            surface: 1,
            root: 1,
            epoch: 1,
            transaction: 1,
            items: items.as_ptr(),
            count: 2,
            bytes: uri.as_ptr(),
            len: uri.len() as u32,
            images: std::ptr::null_mut(),
            image_count: 2,
        };
        let ctx = (&raw mut p).cast();
        #[repr(C, align(8))]
        struct Header([u32; 2]);
        for header in [Header([19, 72]), Header([20, 64])] {
            assert_eq!(unsafe { fb_mount(ctx, (&raw const header).cast()) }, 1);
        }
        assert_eq!(unsafe { fb_mount(ctx, &batch) }, 1);
        batch.images = results.as_mut_ptr();
        batch.image_count = 1;
        assert_eq!(unsafe { fb_mount(ctx, &batch) }, 1);
        assert_eq!(results[0].width, -1);
        batch.image_count = 2;
        assert_eq!(unsafe { fb_mount(ctx, &batch) }, 0);
        assert!(results.iter().all(|r| (r.width, r.height) == (1, 1)));
        let mut scene = p.scene;
        let image = scene.nodes[&2].image.clone().unwrap();
        assert!(std::sync::Arc::ptr_eq(
            &image,
            scene.nodes[&3].image.as_ref().unwrap()
        ));
        assert!(scene.nodes[&2].text.is_empty());
        let clear = Mutation {
            op: 16,
            len: 0,
            ..first
        };
        assert!(scene.commit(1, 2, &[clear, second], uri).is_none());
        assert!(scene.nodes[&2].image.is_some());
        scene.trim_images();
        scene.commit(1, 2, &[clear], &[]).unwrap();
        assert!(scene.nodes[&2].image.is_none());
        assert_eq!(scene.nodes[&3].image.as_ref().unwrap().pixels.width(), 1);
        scene
            .commit(1, 3, &[Mutation { op: 16, ..first }], uri)
            .unwrap();
        assert!(!std::sync::Arc::ptr_eq(
            &image,
            scene.nodes[&2].image.as_ref().unwrap()
        ));
    }
    #[test]
    fn mixed_runs_validate_utf8_and_metrics() {
        let first = TextRun {
            font_id: 0,
            italic: 0,
            letter_spacing: 0.,
            decoration: 0,
            decoration_style: 0,
            decoration_rgba: 0,
            end: 3,
            size: 20.,
            line_height: 0.,
            bold: 1,
            rgba: 0,
            shadow_x: 0.,
            shadow_y: 0.,
            shadow_blur: 0.,
            shadow_rgba: 0,
            variant: 0,
        };
        let last = TextRun { end: 4, ..first };
        assert!(valid_runs("한x", &[first, last]));
        assert!(!valid_runs("한x", &[first]));
        assert!(!valid_runs("한x", &[first, first, last]));
        assert!(!valid_runs("한x", &[TextRun { end: 1, ..first }, last]));
        assert!(!valid_runs(
            "한x",
            &[TextRun {
                size: f32::NAN,
                ..last
            }]
        ));
        assert!(!valid_runs("한x", &[TextRun { bold: 2, ..last }]));
        assert!(!valid_runs("한x", &[TextRun { italic: 2, ..last }]));
        assert!(!valid_runs(
            "한x",
            &[TextRun {
                font_id: u32::MAX,
                ..last
            }]
        ));
        let styled = TextRun {
            shadow_x: 4096.,
            shadow_y: -4096.,
            shadow_blur: 1024.,
            shadow_rgba: 0xff0000ff,
            variant: 0x03ff_fffe,
            ..last
        };
        assert!(valid_runs("한x", &[TextRun { end: 3, ..styled }, TextRun { end: 4, ..styled }]));
        for bad in [
            TextRun { shadow_x: f32::NAN, ..styled },
            TextRun { shadow_y: f32::INFINITY, ..styled },
            TextRun { shadow_x: 4096.1, ..styled },
            TextRun { shadow_y: -4096.1, ..styled },
            TextRun { shadow_blur: -0.1, ..styled },
            TextRun { shadow_blur: 1024.1, ..styled },
            TextRun { shadow_blur: f32::NAN, ..styled },
            TextRun { variant: 1, ..styled },
            TextRun { variant: 0x0400_0000, ..styled },
        ] {
            assert!(!valid_runs("한x", &[TextRun { end: 3, ..bad }, last]));
        }
        assert_eq!(font_features(0), Vec::<String>::new());
        assert_eq!(font_features(1 << 1 | 1 << 4 | 1 << 6 | 1 << 25), ["smcp", "tnum", "ss01", "ss20"]);
        assert!(font_features(1).is_empty());
    }
    #[test]
    fn text_ranges_and_scroll_coordinates() {
        let mut style = Style {
            bold_start: 4,
            bold_end: 5,
            ..Default::default()
        };
        assert!(valid_run("💡A", style));
        style.bold_start = 2;
        assert!(!valid_run("💡A", style));
        let mut scene = Scene::new(1);
        let mut items = Vec::new();
        for (tag, kind, y, h) in [(2, 5, 0., 100.), (3, 1, 0., 180.), (4, 1, 120., 30.)] {
            let m = Mutation {
                affine: [1., 0., 0., 1., 0., 0.],
                opacity: 1.,
                op: 1,
                tag,
                kind,
                generation: 1,
                layout: Layout {
                    y,
                    w: 100.,
                    h,
                    scale: 1.,
                    ..Default::default()
                },
                ..Default::default()
            };
            items.extend([
                m,
                Mutation {
                    op: 4,
                    parent: tag - 1,
                    ..m
                },
            ]);
        }
        scene.commit(1, 1, &items, &[]).unwrap();
        assert_eq!(scene.hit(10., 125.), None);
        assert_eq!(scene.scroll(10., 50., (0., -200.), false), Some(80.));
        assert_eq!(scene.hit(10., 45.), Some(4));
        assert_eq!(scene.input(4, 10., 45.).unwrap().local_y, 5.);
        let mut shrink = items[2];
        shrink.op = 16;
        shrink.layout.h = 100.;
        scene.commit(1, 2, &[shrink], &[]).unwrap();
        assert_eq!(scene.nodes[&2].scroll, 0.);
        let disabled = Mutation {
            op: 16,
            scroll_disabled: 1,
            ..items[0]
        };
        scene.commit(1, 3, &[disabled], &[]).unwrap();
        assert_eq!(scene.scroll(10., 50., (0., -20.), false), None);
        for (i, (pointer_events, expected)) in [(1, None), (2, Some(3)), (3, Some(2)), (0, Some(3))]
            .into_iter()
            .enumerate()
        {
            scene
                .commit(
                    1,
                    4 + i as u64,
                    &[Mutation {
                        pointer_events,
                        ..disabled
                    }],
                    &[],
                )
                .unwrap();
            assert_eq!(scene.hit(10., 50.), expected);
        }
    }
    #[test]
    fn inactive_screen_and_asymmetric_corners() {
        let mut scene = Scene::new(1);
        let screen = Mutation {
            op: 1,
            tag: 2,
            kind: 8,
            generation: 1,
            opacity: 1.,
            affine: [1., 0., 0., 1., 0., 0.],
            layout: Layout {
                w: 100.,
                h: 100.,
                scale: 1.,
                ..Default::default()
            },
            corners: [20., 0., 0.],
            vertical_radii: [0., 10., 0., 0.],
            ..Default::default()
        };
        scene
            .commit(
                1,
                1,
                &[
                    screen,
                    Mutation {
                        op: 4,
                        parent: 1,
                        ..screen
                    },
                ],
                &[],
            )
            .unwrap();
        assert_eq!(scene.hit(1., 1.), Some(2));
        assert_eq!(scene.hit(99., 1.), None);
        assert_eq!(scene.hit(99., 8.), Some(2));
        assert_eq!(scene.hit(99., 99.), Some(2));
        let hidden = Mutation {
            op: 16,
            screen_hidden: 1,
            ..screen
        };
        scene.commit(1, 2, &[hidden], &[]).unwrap();
        assert_eq!(scene.hit(50., 50.), None);
        assert!(!scene.attached(2));
        assert!(scene.input(2, 50., 50.).is_none());
        assert!(
            scene
                .commit(
                    1,
                    3,
                    &[Mutation {
                        screen_hidden: 2,
                        ..hidden
                    }],
                    &[]
                )
                .is_none()
        );
    }
    #[test]
    fn affine_hit_and_edit_order() {
        let mut scene = Scene::new(1);
        let input = Mutation {
            op: 1,
            tag: 2,
            kind: 6,
            input_limit: 80,
            input_bold: 1,
            generation: 1,
            layout: Layout {
                w: 100.,
                h: 30.,
                scale: 1.,
                ..Default::default()
            },
            style: Style {
                size: 14.,
                bold_end: 0,
                ..Default::default()
            },
            affine: [1., 0., 0., 1., 40., 50.],
            opacity: 1.,
            len: 3,
            event_count: 2,
            ..Default::default()
        };
        scene
            .commit(
                1,
                1,
                &[
                    input,
                    Mutation {
                        op: 4,
                        parent: 1,
                        ..input
                    },
                ],
                b"abc",
            )
            .unwrap();
        assert_eq!(scene.hit(10., 10.), None);
        assert_eq!(scene.hit(50., 60.), Some(2));
        let local = scene.input(2, 50., 60.).unwrap();
        assert_eq!((local.local_x, local.local_y), (10., 10.));
        let stale = Mutation {
            op: 16,
            event_count: 1,
            affine: [0.; 6],
            ..input
        };
        scene.nodes.get_mut(&2).unwrap().focused = true;
        scene
            .commit(1, 2, &[Mutation { len: 0, ..stale }], b"")
            .unwrap();
        assert!(scene.nodes[&2].focused);
        assert_eq!(scene.nodes[&2].data.input_bold, 1);
        assert_eq!(scene.ops & 16, 16);
        assert!(
            scene
                .commit(
                    1,
                    3,
                    &[Mutation {
                        event_count: 3,
                        ..stale
                    }],
                    b"bad"
                )
                .is_none()
        );
        assert_eq!(scene.nodes[&2].text, "abc");
        assert_eq!(scene.hit(50., 60.), None);
        scene
            .commit(1, 3, &[Mutation { op: 16, ..input }], b"new")
            .unwrap();
        assert_eq!(scene.nodes[&2].text, "new");
        scene
            .commit(
                1,
                4,
                &[Mutation {
                    op: 16,
                    input_limit: 0,
                    ..input
                }],
                b"new",
            )
            .unwrap();
        assert!(!scene.nodes[&2].focused);
        scene
            .commit(1, 5, &[Mutation { op: 16, ..input }], b"new")
            .unwrap();
        scene.nodes.get_mut(&2).unwrap().focused = true;
        scene
            .commit(
                1,
                6,
                &[Mutation {
                    op: 8,
                    parent: 1,
                    ..input
                }],
                &[],
            )
            .unwrap();
        assert!(!scene.nodes[&2].focused);
        assert!(scene.input(2, 0., 0.).is_none());
    }
    #[test]
    fn mounted_input_fits_the_edit_event_limit() {
        let mut scene = Scene::new(1);
        let input = Mutation {
            op: 1,
            tag: 2,
            generation: 1,
            kind: 6,
            input_limit: i32::MAX as u32,
            layout: Layout {
                scale: 1.,
                ..Default::default()
            },
            style: Style {
                size: 16.,
                ..Default::default()
            },
            len: editor::MAX_INPUT_BYTES as u32,
            ..Default::default()
        };
        let payload = vec![b'a'; editor::MAX_INPUT_BYTES + 1];
        scene.apply(&[input], &payload).unwrap();
        assert_eq!(scene.nodes[&2].text.len(), editor::MAX_INPUT_BYTES);
        let oversized = Mutation {
            op: 16,
            len: input.len + 1,
            ..input
        };
        assert!(scene.apply(&[oversized], &payload).is_none());
        assert_eq!(scene.nodes[&2].text.len(), editor::MAX_INPUT_BYTES);
    }
    #[test]
    fn stale_input_cannot_keep_line_breaks_after_secure_transition() {
        let mut scene = Scene::new(1);
        let input = Mutation {
            op: 1,
            tag: 2,
            generation: 1,
            kind: 6,
            input_limit: 20,
            input_flags: 1,
            layout: Layout {
                scale: 1.,
                ..Default::default()
            },
            event_count: 2,
            len: 3,
            opacity: 1.,
            style: Style {
                size: 16.,
                ..Default::default()
            },
            ..Default::default()
        };
        scene.apply(&[input], b"a\nb").unwrap();
        assert_eq!(scene.nodes[&2].text, "a\nb");
        let secure = Mutation {
            op: 16,
            event_count: 1,
            input_flags: 2,
            ..input
        };
        scene.apply(&[secure], b"old").unwrap();
        assert_eq!(scene.nodes[&2].text, "ab");
        assert_eq!(scene.nodes[&2].data.event_count, 2);
        scene
            .apply(
                &[Mutation {
                    event_count: 2,
                    ..secure
                }],
                b"c\rd",
            )
            .unwrap();
        assert_eq!(scene.nodes[&2].text, "cd");
        let unchanged = Mutation {
            input_flags: 18,
            event_count: 2,
            len: 0,
            ..secure
        };
        scene.apply(&[unchanged], &[]).unwrap();
        assert_eq!(scene.nodes[&2].text, "cd");
        assert!(
            scene
                .apply(
                    &[Mutation {
                        op: 1,
                        tag: 4,
                        ..unchanged
                    }],
                    &[]
                )
                .is_none()
        );
        assert!(
            scene
                .apply(
                    &[Mutation {
                        len: 1,
                        ..unchanged
                    }],
                    b"x"
                )
                .is_none()
        );
    }
    #[test]
    fn malformed_paint_records_roll_back_the_whole_transaction() {
        let mut scene = Scene::new(1);
        let create = Mutation {
            op: 1,
            tag: 2,
            generation: 1,
            kind: 1,
            opacity: 1.,
            layout: Layout {
                scale: 1.,
                ..Default::default()
            },
            style: Style {
                clip: 1,
                ..Default::default()
            },
            ..Default::default()
        };
        let next = Mutation { tag: 3, ..create };
        for invalid in [
            Mutation {
                effects_offset: u32::MAX,
                effects_len: 20,
                ..next
            },
            Mutation {
                effects_len: 19,
                ..next
            },
            Mutation {
                kind: 12,
                svg_len: 20,
                ..next
            },
            Mutation {
                kind: 13,
                svg_offset: 19,
                svg_len: 9,
                ..next
            },
            Mutation {
                filter_offset: 1,
                filter_count: 1,
                ..next
            },
            Mutation {
                filter_count: u32::MAX,
                ..next
            },
            Mutation {
                vertical_radii: [f32::INFINITY; 4],
                ..next
            },
            Mutation {
                border_styles: [0, 0, 3, 0],
                ..next
            },
            Mutation {
                selectable: 1,
                ..next
            },
            Mutation {
                kind: 14,
                overlay_flags: 2,
                ..next
            },
        ] {
            assert!(scene.commit(1, 1, &[create, invalid], &[0; 20]).is_none());
            assert_eq!((scene.transaction, scene.nodes.len()), (0, 1));
        }
        scene.commit(1, 1, &[create, next], &[]).unwrap();
        assert_eq!(scene.nodes.len(), 3);
    }
    #[test]
    fn rejects_stale_or_partial_batches() {
        let mut p = Probe {
            scene: Scene::new(4),
            ..Default::default()
        };
        let create = Mutation {
            op: 1,
            kind: 1,
            tag: 2,
            generation: 1,
            layout: Layout {
                scale: 1.,
                ..Default::default()
            },
            ..Default::default()
        };
        let attach = Mutation {
            op: 4,
            parent: 1,
            ..create
        };
        let mut submit = |epoch, transaction, items: &[Mutation]| {
            let batch = Batch {
                version: 24,
                size: size_of::<Batch>() as u32,
                surface: 1,
                root: 1,
                epoch,
                transaction,
                items: items.as_ptr(),
                count: items.len() as u32,
                bytes: std::ptr::null(),
                len: 0,
                image_count: 0,
                images: std::ptr::null_mut(),
            };
            unsafe { fb_mount((&raw mut p).cast(), &batch) }
        };
        assert_eq!(submit(3, 1, &[create]), 1);
        assert_eq!(submit(4, 1, &[create, Mutation { index: 1, ..attach }]), 5);
        assert_eq!(submit(4, 1, &[create, attach]), 0);
        assert_eq!(submit(4, 1, &[]), 1);
        assert_eq!(
            submit(
                4,
                2,
                &[Mutation {
                    op: 16,
                    generation: 2,
                    ..create
                }]
            ),
            5
        );
        assert_eq!(submit(4, 2, &[Mutation { op: 2, ..create }]), 5);
        assert_eq!(
            submit(
                4,
                2,
                &[
                    Mutation { op: 8, ..attach },
                    Mutation {
                        parent: 2,
                        ..attach
                    }
                ]
            ),
            5
        );
        assert_eq!(p.scene.nodes[&1].children, vec![2]);
        assert_eq!(p.frames.len(), 1);
    }
    #[test]
    fn fabric_to_skia() {
        for epoch in 1..=2 {
            let frames = layout_probe(epoch).unwrap();
            let first = &frames[0];
            assert_eq!(first.nodes.len(), 201);
            for i in 0..100 {
                let tag = 2 + i * 3;
                let cell = first.nodes[&tag].data;
                let l = cell.layout;
                assert_eq!(
                    (l.x, l.y, l.w, l.h),
                    ((4 + i % 10 * 80) as f32, (4 + i / 10 * 60) as f32, 72., 52.)
                );
                assert_eq!((cell.style.radius, cell.style.clip), (10., 1));
                let t = &first.nodes[&(tag + 1)];
                assert_eq!(t.text, format!("Fabric item {i}"));
                let text = paragraph(&t.text, t.data.style, t.data.layout.w);
                assert_eq!(text.line_number(), 2);
                assert_eq!(t.data.layout.h, text.height().ceil());
                assert_eq!(first.hit(l.x + 10., l.y + 10.), Some(tag + 1));
                assert_eq!(first.hit(l.x + 1., l.y + 1.), None);
                assert_eq!(first.hit(l.x + 73., l.y + 10.), None);
            }
            assert_eq!(&frames[1].nodes[&1].children[..2], &[5, 2]);
            let mut surface = skia_safe::surfaces::raster_n32_premul((800, 600)).unwrap();
            for (i, frame) in frames.iter().enumerate() {
                frame.draw(surface.canvas());
                let pixels = surface.peek_pixels().unwrap();
                assert_eq!(pixels.get_color((4, 4)), Color::WHITE);
                assert_eq!(
                    pixels.get_color((100, 51)),
                    [color(0x23486bff), color(0x007f61ff), Color::WHITE][i]
                );
            }
        }
    }
}
