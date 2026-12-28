use super::{Node, color};
use base64::{Engine as _, engine::general_purpose::STANDARD_PAD_INDIFFERENT};
use skia_safe::{
    BlendMode, Canvas, FilterMode, Image, Matrix, Paint, Rect, TileMode, color_filters,
};

const MAX_CHARS: usize = super::MAX_IMAGE_BYTES.div_ceil(3) * 4;

impl Node {
    pub(super) fn draw_image(&self, canvas: &Canvas, image: &Image, bounds: Rect) {
        if bounds.is_empty() {
            return;
        }
        let mut paint = Paint::default();
        if self.data.image_tinted != 0 {
            paint.set_color_filter(color_filters::blend(
                color(self.data.style.foreground),
                BlendMode::SrcIn,
            ));
        }
        let (w, h) = (image.width() as f32, image.height() as f32);
        let (sx, sy) = (bounds.width() / w, bounds.height() / h);
        let natural = self.data.image_scale.recip();
        let scale = match self.data.image_mode {
            0 => sx.max(sy),
            1 => sx.min(sy),
            2 => {
                canvas.draw_image_rect_with_sampling_options(
                    image,
                    None,
                    bounds,
                    FilterMode::Linear,
                    &paint,
                );
                return;
            }
            3 => sx.min(sy).min(natural),
            4 => {
                let step = sx.min(sy).min(natural);
                let matrix = Matrix::scale((step, step));
                if let Some(shader) = image.to_shader(
                    (TileMode::Repeat, TileMode::Repeat),
                    FilterMode::Linear,
                    &matrix,
                ) {
                    paint.set_shader(shader);
                    canvas.draw_rect(bounds, &paint);
                }
                return;
            }
            5 => natural,
            _ => unreachable!(),
        };
        let (width, height) = (w * scale, h * scale);
        let (x, y) = if self.data.image_mode == 5 {
            (0., 0.)
        } else {
            (
                (bounds.width() - width) * 0.5,
                (bounds.height() - height) * 0.5,
            )
        };
        let dest = Rect::from_xywh(x, y, width, height);
        canvas.draw_image_rect_with_sampling_options(image, None, dest, FilterMode::Linear, &paint);
    }
}
pub(super) fn data_image(uri: &str) -> Option<Image> {
    let (extension, data) = data_bytes(uri)?;
    super::decode_image(extension, &data)
}
pub(super) fn extension(mime: &str) -> Option<&'static str> {
    match mime {
        "image/png" => Some("png"),
        "image/jpeg" => Some("jpeg"),
        "image/webp" => Some("webp"),
        "image/gif" => Some("gif"),
        _ => None,
    }
}
fn data_bytes(uri: &str) -> Option<(&'static str, Vec<u8>)> {
    let (mime, payload) = uri.strip_prefix("data:")?.split_once(";base64,")?;
    let extension = extension(mime)?;
    if payload.len() > MAX_CHARS {
        return None;
    }
    Some((extension, STANDARD_PAD_INDIFFERENT.decode(payload).ok()?))
}
pub(super) fn static_gif_size(data: &[u8], max_edge: u32) -> Option<(u32, u32)> {
    use std::io::BufRead;
    let mut options = gif::DecodeOptions::new();
    options.check_frame_consistency(true);
    options.check_lzw_end_code(true);
    let mut decoder = options.read_info(data).ok()?;
    let size = within((decoder.width().into(), decoder.height().into()), max_edge)?;
    let frame = decoder.next_frame_info().ok()??;
    within((frame.width.into(), frame.height.into()), max_edge)?;
    let colors = decoder.palette().ok()?.len() / 3;
    let mut pixels = vec![0; decoder.buffer_size()];
    if !decoder.fill_buffer(&mut pixels).ok()?
        || pixels.iter().any(|&i| i as usize >= colors)
        || decoder.fill_buffer(&mut [0]).ok()?
        || decoder.next_frame_info().ok()?.is_some()
    {
        return None;
    }
    let mut tail = decoder.into_inner();
    tail.fill_buf().ok()?.is_empty().then_some(size)
}

pub(super) fn static_webp_size(data: &[u8], max_edge: u32) -> Option<(u32, u32)> {
    let header = data.first_chunk::<12>()?;
    if header[..4] != *b"RIFF" || header[8..] != *b"WEBP" {
        return None;
    }
    let declared = usize::try_from(u32::from_le_bytes(header[4..8].try_into().ok()?)).ok()?;
    let mut rest = data.get(12..8_usize.checked_add(declared)?)?;
    let (mut canvas, mut image, mut first) = (None, None, true);
    while !rest.is_empty() {
        let (tag, payload) = chunk(&mut rest)?;
        match tag {
            b"VP8X" if first => canvas = Some(vp8x(payload)?),
            b"VP8X" | b"ANIM" | b"ANMF" => return None,
            b"VP8 " if image.is_none() => image = Some(within(vp8(payload)?, max_edge)?),
            b"VP8L" if image.is_none() => image = Some(within(vp8l(payload)?, max_edge)?),
            b"VP8 " | b"VP8L" => return None,
            _ => {}
        }
        first = false;
    }
    let size = image?;
    match canvas {
        Some(canvas) => within(canvas, max_edge),
        None => Some(size),
    }
}
fn chunk<'a>(rest: &mut &'a [u8]) -> Option<(&'a [u8; 4], &'a [u8])> {
    let header = rest.first_chunk::<8>()?;
    let len = usize::try_from(u32::from_le_bytes(header[4..].try_into().ok()?)).ok()?;
    let (payload, tail) = rest[8..].split_at_checked(len)?;
    *rest = tail.get(len & 1..)?;
    Some((header.first_chunk()?, payload))
}
fn vp8x(payload: &[u8]) -> Option<(u32, u32)> {
    let bytes: &[u8; 10] = payload.try_into().ok()?;
    if bytes[0] & 0x02 != 0 {
        return None;
    }
    Some((1 + le24(&bytes[4..7])?, 1 + le24(&bytes[7..10])?))
}
fn vp8(payload: &[u8]) -> Option<(u32, u32)> {
    let bytes = payload.first_chunk::<10>()?;
    if bytes[0] & 1 != 0 || bytes[3..6] != [0x9d, 0x01, 0x2a] {
        return None;
    }
    let width = u16::from_le_bytes([bytes[6], bytes[7]]) & 0x3fff;
    let height = u16::from_le_bytes([bytes[8], bytes[9]]) & 0x3fff;
    Some((width.into(), height.into()))
}
fn vp8l(payload: &[u8]) -> Option<(u32, u32)> {
    let bytes = payload.first_chunk::<5>()?;
    let bits = u32::from_le_bytes(bytes[1..].try_into().ok()?);
    if bytes[0] != 0x2f || bits >> 29 != 0 {
        return None;
    }
    Some((1 + (bits & 0x3fff), 1 + ((bits >> 14) & 0x3fff)))
}
fn le24(bytes: &[u8]) -> Option<u32> {
    let [a, b, c] = bytes.first_chunk::<3>()?;
    Some(u32::from(*a) | u32::from(*b) << 8 | u32::from(*c) << 16)
}
fn within(size: (u32, u32), max_edge: u32) -> Option<(u32, u32)> {
    ((1..=max_edge).contains(&size.0) && (1..=max_edge).contains(&size.1)).then_some(size)
}

#[cfg(test)]
mod tests {
    use super::super::MAX_IMAGE_BYTES;
    use super::{MAX_CHARS, data_bytes, data_image, static_gif_size, static_webp_size};
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use skia_safe::{Color, EncodedImageFormat, Image, Paint, Rect, surfaces};

    const EDGE: u32 = 4096;

    #[test]
    fn gif_requires_one_complete_frame_inside_the_canvas() {
        let mut gif = STANDARD
            .decode("R0lGODlhBQADAPAAAAD//wAAACH5BAAAAAAALAAAAAAFAAMAAAIDhI9ZADs=")
            .unwrap();
        assert_eq!(static_gif_size(&gif, EDGE), Some((5, 3)));
        assert_eq!(static_gif_size(&gif, 4), None);
        gif[32] = 6;
        assert_eq!(static_gif_size(&gif, EDGE), None);
        gif[32] = 4;
        assert_eq!(static_gif_size(&gif, EDGE), None);
    }

    fn riff(declared: Option<usize>, chunks: &[(&[u8; 4], &[u8])]) -> Vec<u8> {
        let mut file = b"RIFF\0\0\0\0WEBP".to_vec();
        for &(tag, payload) in chunks {
            file.extend_from_slice(tag);
            file.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            file.extend_from_slice(payload);
            file.resize(file.len() + payload.len() % 2, 0);
        }
        let len = declared.unwrap_or(file.len() - 8) as u32;
        file[4..8].copy_from_slice(&len.to_le_bytes());
        file
    }
    fn vp8(width: u16, height: u16) -> Vec<u8> {
        let mut payload = vec![0, 0, 0, 0x9d, 0x01, 0x2a];
        payload.extend_from_slice(&width.to_le_bytes());
        payload.extend_from_slice(&height.to_le_bytes());
        payload
    }
    fn vp8l(width: u32, height: u32, version: u32) -> Vec<u8> {
        let bits = (width - 1) | ((height - 1) << 14) | (version << 29);
        [vec![0x2f], bits.to_le_bytes().to_vec()].concat()
    }
    fn vp8x(flags: u8, width: u32, height: u32) -> Vec<u8> {
        let [a, b, c, _] = (width - 1).to_le_bytes();
        let [d, e, f, _] = (height - 1).to_le_bytes();
        vec![flags, 0, 0, 0, a, b, c, d, e, f]
    }
    fn anmf(frame: &[u8]) -> Vec<u8> {
        let mut payload = vec![0; 16];
        payload.extend_from_slice(b"VP8 ");
        payload.extend_from_slice(&(frame.len() as u32).to_le_bytes());
        payload.extend_from_slice(frame);
        payload
    }

    #[test]
    fn simple_formats() {
        assert_eq!(
            static_webp_size(&riff(None, &[(b"VP8 ", &vp8(90, 60))]), EDGE),
            Some((90, 60))
        );
        assert_eq!(
            static_webp_size(&riff(None, &[(b"VP8L", &vp8l(60, 40, 0))]), EDGE),
            Some((60, 40))
        );
        assert_eq!(
            static_webp_size(&riff(None, &[(b"VP8 ", &vp8(90, 60))]), 89),
            None
        );
        assert_eq!(
            static_webp_size(&riff(None, &[(b"VP8L", &vp8l(4096, 4096, 0))]), EDGE),
            Some((4096, 4096))
        );
    }

    #[test]
    fn extended_still_reports_the_canvas_size() {
        let still = riff(
            None,
            &[
                (b"VP8X", &vp8x(0x38, 75, 50)),
                (b"ICCP", &[0; 3]),
                (b"ALPH", &[0; 5]),
                (b"VP8 ", &vp8(75, 50)),
                (b"EXIF", &[0; 4]),
            ],
        );
        assert_eq!(static_webp_size(&still, EDGE), Some((75, 50)));
        let smaller = riff(
            None,
            &[(b"VP8X", &vp8x(0x10, 75, 50)), (b"VP8L", &vp8l(60, 40, 0))],
        );
        assert_eq!(static_webp_size(&smaller, EDGE), Some((75, 50)));
    }

    #[test]
    fn animation_is_rejected() {
        let frame = anmf(&vp8(20, 20));
        for file in [
            riff(
                None,
                &[
                    (b"VP8X", &vp8x(0x02, 20, 20)),
                    (b"ANIM", &[0; 6]),
                    (b"ANMF", &frame),
                ],
            ),
            riff(
                None,
                &[(b"VP8X", &vp8x(0x02, 20, 20)), (b"VP8 ", &vp8(20, 20))],
            ),
            riff(
                None,
                &[
                    (b"VP8X", &vp8x(0, 20, 20)),
                    (b"ANIM", &[0; 6]),
                    (b"ANMF", &frame),
                ],
            ),
            riff(None, &[(b"VP8X", &vp8x(0, 20, 20)), (b"ANMF", &frame)]),
        ] {
            assert_eq!(static_webp_size(&file, EDGE), None);
        }
    }

    #[test]
    fn oversized_declarations_are_rejected() {
        for file in [
            riff(
                None,
                &[
                    (b"VP8X", &vp8x(0, 16384, 16384)),
                    (b"VP8L", &vp8l(60, 40, 0)),
                ],
            ),
            riff(
                None,
                &[(b"VP8X", &vp8x(0, 4096, 4097)), (b"VP8 ", &vp8(60, 40))],
            ),
            riff(None, &[(b"VP8L", &vp8l(16384, 16384, 0))]),
            riff(None, &[(b"VP8 ", &vp8(16384, 40))]),
            riff(None, &[(b"VP8 ", &vp8(0, 40))]),
            riff(
                None,
                &[(b"VP8X", &vp8x(0, 75, 50)), (b"VP8L", &vp8l(4097, 40, 0))],
            ),
        ] {
            assert_eq!(static_webp_size(&file, EDGE), None);
        }
    }

    #[test]
    fn malformed_containers_are_rejected() {
        let frame = vp8(20, 20);
        let mut cut = riff(None, &[(b"VP8 ", &frame)]);
        cut.truncate(cut.len() - 5);
        for file in [
            vec![],
            b"RIFF\0\0\0\0WEBP".to_vec(),
            b"RIFF\x04\0\0\0WAVEfmt ".to_vec(),
            b"\x89PNG\r\n\x1a\n\0\0\0\0IHDR".to_vec(),
            riff(Some(1000), &[(b"VP8 ", &frame)]),
            riff(Some(10), &[(b"VP8 ", &frame)]),
            riff(None, &[(b"VP8 ", &frame[..9])]),
            riff(None, &[(b"VP8 ", &[0; 20])]),
            riff(None, &[(b"VP8L", &[0x2e, 0, 0, 0, 0, 0])]),
            riff(None, &[(b"VP8L", &vp8l(20, 20, 1))]),
            riff(None, &[(b"VP8X", &[0; 11]), (b"VP8 ", &frame)]),
            riff(None, &[(b"VP8 ", &frame), (b"VP8X", &vp8x(0, 20, 20))]),
            riff(None, &[(b"VP8 ", &frame), (b"VP8L", &vp8l(20, 20, 0))]),
            riff(None, &[(b"VP8X", &vp8x(0, 20, 20))]),
            riff(None, &[]),
            cut,
        ] {
            assert_eq!(static_webp_size(&file, EDGE), None);
        }
    }

    #[test]
    fn padding_and_trailing_bytes_are_tolerated() {
        let mut file = riff(None, &[(b"VP8L", &vp8l(60, 40, 0)), (b"ICCP", &[0; 1])]);
        assert_eq!(static_webp_size(&file, EDGE), Some((60, 40)));
        file.extend_from_slice(&[0; 4]);
        assert_eq!(static_webp_size(&file, EDGE), Some((60, 40)));
    }

    fn encoded(format: EncodedImageFormat) -> Vec<u8> {
        let mut surface = surfaces::raster_n32_premul((4, 3)).unwrap();
        surface.canvas().clear(Color::RED);
        surface
            .image_snapshot()
            .encode(None, format, 100)
            .unwrap()
            .as_bytes()
            .to_vec()
    }
    fn uri(mime: &str, bytes: &[u8]) -> String {
        format!("data:{mime};base64,{}", STANDARD.encode(bytes))
    }
    fn rgba(image: &Image, x: i32, y: i32) -> (u8, u8, u8, u8) {
        let color = image.peek_pixels().unwrap().get_color((x, y));
        (color.r(), color.g(), color.b(), color.a())
    }
    fn near(color: (u8, u8, u8, u8), expected: [u8; 3]) -> bool {
        color.3 == 255
            && [color.0, color.1, color.2]
                .into_iter()
                .zip(expected)
                .all(|(value, expected)| value.abs_diff(expected) <= 4)
    }

    #[test]
    fn data_uris_decode_real_pixels_in_each_codec() {
        for (mime, extension, format) in [
            ("image/png", "png", EncodedImageFormat::PNG),
            ("image/jpeg", "jpeg", EncodedImageFormat::JPEG),
            ("image/webp", "webp", EncodedImageFormat::WEBP),
        ] {
            let image = data_image(&uri(mime, &encoded(format))).unwrap();
            assert_eq!((image.width(), image.height()), (4, 3), "{mime}");
            assert!(near(rgba(&image, 2, 1), [255, 0, 0]), "{mime}");
            assert_eq!(
                data_bytes(&uri(mime, &[0])).map(|(extension, _)| extension),
                Some(extension)
            );
        }
    }

    #[test]
    fn transparent_data_webp_keeps_its_alpha() {
        let mut surface = surfaces::raster_n32_premul((8, 6)).unwrap();
        let canvas = surface.canvas();
        canvas.clear(Color::TRANSPARENT);
        let mut paint = Paint::default();
        paint.set_color(Color::RED);
        canvas.draw_rect(Rect::from_xywh(0., 0., 4., 6.), &paint);
        let bytes = surface
            .image_snapshot()
            .encode(None, EncodedImageFormat::WEBP, 100)
            .unwrap();
        let image = data_image(&uri("image/webp", bytes.as_bytes())).unwrap();
        assert_eq!((image.width(), image.height()), (8, 6));
        assert!(near(rgba(&image, 1, 3), [255, 0, 0]));
        assert_eq!(rgba(&image, 6, 3), (0, 0, 0, 0));
    }

    #[test]
    fn declared_type_must_match_the_signature() {
        let png = encoded(EncodedImageFormat::PNG);
        let jpeg = encoded(EncodedImageFormat::JPEG);
        let webp = encoded(EncodedImageFormat::WEBP);
        for (mime, bytes) in [
            ("image/jpeg", &png),
            ("image/webp", &png),
            ("image/gif", &png),
            ("image/png", &jpeg),
            ("image/webp", &jpeg),
            ("image/png", &webp),
            ("image/jpeg", &webp),
        ] {
            assert!(data_image(&uri(mime, bytes)).is_none(), "{mime}");
        }
    }

    #[test]
    fn only_supported_base64_image_types_are_accepted() {
        let payload = STANDARD.encode(encoded(EncodedImageFormat::PNG));
        for candidate in [
            format!("data:image/png,{payload}"),
            format!("data:image/png;charset=utf-8;base64,{payload}"),
            format!("data:image/jpg;base64,{payload}"),
            format!("data:IMAGE/PNG;base64,{payload}"),
            format!("data:image/png;base64{payload}"),
            format!("data:image/png;base64,{payload}#x"),
            "data:image/png;base64,".to_owned(),
            "data:image/png,%89PNG%0D%0A%1A%0A".to_owned(),
            format!("file:///tmp/x.png?data:image/png;base64,{payload}"),
        ] {
            assert!(data_image(&candidate).is_none());
        }
    }

    #[test]
    fn payload_is_standard_base64_with_optional_padding() {
        let decoded = |payload: &str| {
            data_bytes(&format!("data:image/png;base64,{payload}")).map(|(_, data)| data)
        };
        assert_eq!(decoded("AA==").as_deref(), Some(&[0u8][..]));
        assert_eq!(decoded("AA").as_deref(), Some(&[0u8][..]));
        assert_eq!(decoded("+/+/").as_deref(), Some(&[0xfb, 0xff, 0xbfu8][..]));
        for payload in [
            "_-_-", "AA\n==", " AA==", "A", "AAAAA", "AB==", "AB=", "A===", "AA=A", "AA=A=",
            "=AAA", "AA===", "AA==AAAA", "A-", "*",
        ] {
            assert_eq!(decoded(payload), None, "{payload:?}");
        }
    }

    #[test]
    fn oversized_payloads_stop_before_decoding() {
        let decoded = |count: usize| {
            data_bytes(&format!("data:image/png;base64,{}", "A".repeat(count)))
                .map(|(_, data)| data.len())
        };
        assert_eq!(decoded(MAX_CHARS), Some(MAX_IMAGE_BYTES + 2));
        assert_eq!(decoded(MAX_CHARS + 4), None);
        assert!(data_image(&format!("data:image/png;base64,{}", "A".repeat(MAX_CHARS))).is_none());
    }
}
