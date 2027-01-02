use std::{fs::File, io::Read, path::Path};

#[cfg(all(feature = "raster", target_os = "linux"))]
pub mod fonts;

pub const MAX_BYTES: u64 = 8 * 1024 * 1024;

pub fn read_asset(root: &Path, uri: &str, limit: usize) -> Option<Vec<u8>> {
    if !root.is_absolute() {
        return None;
    }
    let file = open(root, relative(uri)?)?;
    let info = file.metadata().ok()?;
    if !info.is_file() || info.len() > limit.min(MAX_BYTES as usize) as u64 {
        return None;
    }
    let mut bytes = vec![0; info.len() as usize];
    file.take(info.len()).read_exact(&mut bytes).ok()?;
    Some(bytes)
}

#[cfg(feature = "raster")]
#[derive(Clone, Debug)]
pub struct AnimationFrame {
    pub bytes: Vec<u8>,
    pub duration_ms: u32,
}

#[cfg(feature = "raster")]
#[derive(Clone, Debug)]
pub struct RasterAnimation {
    pub frames: Vec<AnimationFrame>,
    pub loops: Option<u32>,
}

#[cfg(feature = "raster")]
#[derive(Clone)]
pub struct Raster {
    pub bytes: Vec<u8>,
    pub mime: &'static str,
    pub width: u32,
    pub height: u32,
    pub animation: Option<RasterAnimation>,
}

#[cfg(feature = "raster")]
fn encode_png(pixels: &image::RgbaImage) -> Option<Vec<u8>> {
    let mut bytes = std::io::Cursor::new(Vec::new());
    pixels
        .write_to(&mut bytes, image::ImageFormat::Png)
        .ok()?;
    Some(bytes.into_inner())
}

#[cfg(feature = "raster")]
fn animation_from_frames(
    frames: impl Iterator<Item = image::ImageResult<image::Frame>>,
    width: u32,
    height: u32,
    loops: Option<u32>,
) -> Option<Raster> {
    const MAX_FRAMES: usize = 256;
    const MAX_ANIMATION_BYTES: usize = 16 * 1024 * 1024;
    let mut encoded: Vec<(Vec<u8>, u32)> = Vec::new();
    let mut total = 0usize;
    for frame in frames {
        if encoded.len() >= MAX_FRAMES {
            return None;
        }
        let frame = frame.ok()?;
        let (fw, fh) = frame.buffer().dimensions();
        if (fw, fh) != (width, height) {
            return None;
        }
        let (num, den) = frame.delay().numer_denom_ms();
        let duration = if num == 0 || den == 0 {
            100
        } else {
            ((u64::from(num) + u64::from(den) / 2) / u64::from(den)).clamp(1, 60_000) as u32
        };
        let bytes = encode_png(frame.buffer())?;
        total = total.checked_add(bytes.len())?;
        if total > MAX_ANIMATION_BYTES {
            return None;
        }
        encoded.push((bytes, duration));
    }
    if encoded.is_empty() {
        return None;
    }
    if encoded.len() == 1 {
        let bytes = encoded.remove(0).0;
        return Some(Raster {
            bytes,
            mime: "image/png",
            width,
            height,
            animation: None,
        });
    }
    let animation = RasterAnimation {
        frames: encoded
            .iter()
            .map(|(bytes, duration_ms)| AnimationFrame {
                bytes: bytes.clone(),
                duration_ms: *duration_ms,
            })
            .collect(),
        loops,
    };
    let bytes = encoded.remove(0).0;
    Some(Raster {
        bytes,
        mime: "image/png",
        width,
        height,
        animation: Some(animation),
    })
}

#[cfg(feature = "raster")]
impl Raster {
    pub fn byte_len(&self) -> usize {
        self.bytes.len().saturating_add(
            self.animation
                .as_ref()
                .map_or(0, |animation| {
                    animation.frames.iter().map(|frame| frame.bytes.len()).sum()
                }),
        )
    }

    pub fn decodes(&self) -> bool {
        image::load_from_memory(&self.bytes).is_ok()
    }

    pub fn tint(mut self, rgba: u32) -> Option<Self> {
        let [r, g, b, alpha] = rgba.to_be_bytes();
        let tint_frame = |bytes: &[u8]| -> Option<Vec<u8>> {
            let mut pixels = image::load_from_memory(bytes).ok()?.into_rgba8();
            for pixel in pixels.pixels_mut() {
                let coverage = (u16::from(pixel[3]) * u16::from(alpha) + 127) / 255;
                *pixel = image::Rgba([r, g, b, coverage as u8]);
            }
            encode_png(&pixels)
        };
        if let Some(animation) = self.animation.as_mut() {
            for frame in &mut animation.frames {
                frame.bytes = tint_frame(&frame.bytes)?;
            }
            self.bytes = animation.frames[0].bytes.clone();
        } else {
            self.bytes = tint_frame(&self.bytes)?;
        }
        self.mime = "image/png";
        Some(self)
    }

    pub fn crop(mut self, left: u32, top: u32, right: u32, bottom: u32) -> Option<Self> {
        if left >= right || top >= bottom || right > self.width || bottom > self.height {
            return None;
        }
        if (left, top, right, bottom) == (0, 0, self.width, self.height) {
            return Some(self);
        }
        let width = right - left;
        let height = bottom - top;
        let crop_frame = |bytes: &[u8]| -> Option<Vec<u8>> {
            let cropped = image::load_from_memory(bytes)
                .ok()?
                .crop_imm(left, top, width, height);
            let mut png = std::io::Cursor::new(Vec::new());
            cropped.write_to(&mut png, image::ImageFormat::Png).ok()?;
            Some(png.into_inner())
        };
        if let Some(animation) = self.animation.as_mut() {
            for frame in &mut animation.frames {
                frame.bytes = crop_frame(&frame.bytes)?;
            }
            self.bytes = animation.frames[0].bytes.clone();
        } else {
            self.bytes = crop_frame(&self.bytes)?;
        }
        self.mime = "image/png";
        self.width = width;
        self.height = height;
        Some(self)
    }
}

#[cfg(feature = "raster")]
pub fn raster(root: &Path, uri: &str, limit: usize) -> Option<Raster> {
    const PREFIXES: [&str; 4] = [
        "data:image/png;base64,",
        "data:image/jpeg;base64,",
        "data:image/webp;base64,",
        "data:image/gif;base64,",
    ];
    for prefix in PREFIXES {
        let Some(data) = uri.strip_prefix(prefix) else { continue; };
        use base64::{Engine, engine::general_purpose::STANDARD};
        if data.len() > 1024 * 1024 || data.len() > limit.div_ceil(3).saturating_mul(4) {
            return None;
        }
        let bytes = STANDARD.decode(data).ok()?;
        if bytes.len() > limit {
            return None;
        }
        return raster_bytes(bytes).filter(Raster::decodes);
    }
    raster_bytes(read_asset(root, uri, limit)?)
}

#[cfg(feature = "raster")]
pub fn raster_bytes(bytes: Vec<u8>) -> Option<Raster> {
    use image::codecs::gif::GifDecoder;
    use image::codecs::webp::WebPDecoder;
    use image::metadata::LoopCount;
    use image::{AnimationDecoder, ImageFormat, ImageReader};
    if bytes.len() > MAX_BYTES as usize {
        return None;
    }
    let format = image::guess_format(&bytes).ok()?;
    match format {
        ImageFormat::Png | ImageFormat::WebP | ImageFormat::Jpeg | ImageFormat::Gif => {}
        _ => return None,
    }
    let (width, height) = ImageReader::with_format(std::io::Cursor::new(&bytes), format)
        .into_dimensions()
        .ok()?;
    if width == 0
        || height == 0
        || width > 4096
        || height > 4096
        || width * height > 8 * 1024 * 1024
    {
        return None;
    }
    let loops = |count: LoopCount| match count {
        LoopCount::Infinite => None,
        LoopCount::Finite(n) => Some(n.get()),
    };
    if format == ImageFormat::Gif {
        let decoder = GifDecoder::new(std::io::Cursor::new(bytes.as_slice())).ok()?;
        let loops = loops(decoder.loop_count());
        return animation_from_frames(decoder.into_frames(), width, height, loops);
    }
    if format == ImageFormat::WebP {
        let decoder = WebPDecoder::new(std::io::Cursor::new(bytes.as_slice())).ok()?;
        if decoder.has_animation() {
            let loops = loops(decoder.loop_count());
            return animation_from_frames(decoder.into_frames(), width, height, loops);
        }
        let pixels = image::DynamicImage::from_decoder(decoder).ok()?;
        let mut png = std::io::Cursor::new(Vec::new());
        pixels.write_to(&mut png, ImageFormat::Png).ok()?;
        if png.position() > MAX_BYTES {
            return None;
        }
        return Some(Raster {
            bytes: png.into_inner(),
            mime: "image/png",
            width,
            height,
            animation: None,
        });
    }
    Some(Raster {
        bytes,
        mime: if format == ImageFormat::Png { "image/png" } else { "image/jpeg" },
        width,
        height,
        animation: None,
    })
}

#[cfg(all(test, feature = "raster"))]
#[test]
fn inline_images_are_bounded_png_only() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let mut bytes = std::io::Cursor::new(Vec::new());
    image::RgbImage::new(2, 3)
        .write_to(&mut bytes, image::ImageFormat::Png)
        .unwrap();
    let png = bytes.into_inner();
    let uri = format!("data:image/png;base64,{}", STANDARD.encode(&png));
    let load = |s: &str, limit| raster(Path::new("/"), s, limit);
    assert_eq!(load(&uri, png.len()).unwrap().height, 3);
    assert!(load(&uri, png.len() - 1).is_none());
    assert!(load(&uri.replace("png", "svg+xml"), 1024).is_none());
    assert!(load("data:image/png;base64,PHN2Zy8+", 1024).is_none());
    assert!(load("data:image/png;base64,%%%", 1024).is_none());
    let truncated = STANDARD.encode(&png[..png.len() / 2]);
    assert!(load(&format!("data:image/png;base64,{truncated}"), 1024).is_none());
    let oversized = format!("data:image/png;base64,{}", "A".repeat(1024 * 1024 + 4));
    assert!(load(&oversized, usize::MAX).is_none());
}

#[cfg(all(test, feature = "raster"))]
#[test]
fn animated_gif_and_webp_preserve_frames_and_delays() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    const GIF: &str = "R0lGODlhAgACAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAAAAAACwAAAAAAgACAAACAoRRACH5BAAAAAAALAAAAAACAAIAgAAA/wAAAAIChFEAOw==";
    const WEBP: &str = "UklGRsAAAABXRUJQVlA4WAoAAAACAAAAAQAAAQAAQU5JTQYAAAD/////AABBTk1GSAAAAAAAAAAAAAEAAAEAAGQAAAJWUDggMAAAANABAJ0BKgIAAgACADQloAJ0ugH4AAOwAP7wxAv/ILlhdcjX/yA/5Af8gP/48gAAAEFOTUZEAAAAAAAAAAAAAQAAAQAAZAAAAFZQOCAsAAAAlAEAnQEqAgACAAAANCWgAnS6AAOYAP75k2//kB//kB//kB//ID/iF3sgMAA=";
    for encoded in [GIF, WEBP] {
        let decoded = raster_bytes(STANDARD.decode(encoded).unwrap()).unwrap();
        assert_eq!((decoded.width, decoded.height), (2, 2));
        let animation = decoded.animation.unwrap();
        assert_eq!(animation.frames.len(), 2);
        assert!(animation.frames.iter().all(|f| f.duration_ms > 0 && f.duration_ms <= 60_000));
        assert_ne!(animation.frames[0].bytes, animation.frames[1].bytes);
        assert_eq!(decoded.bytes, animation.frames[0].bytes);
        let uri = format!("data:image/{};base64,{}", if encoded == GIF { "gif" } else { "webp" }, encoded);
        let inline = raster(Path::new("/"), &uri, 2 * 1024 * 1024).unwrap();
        assert_eq!(inline.animation.unwrap().frames.len(), 2);
    }
}

#[cfg(all(test, feature = "raster"))]
#[test]
fn static_webp_becomes_png_with_the_same_alpha_and_pixels() {
    let pixel = image::Rgba([22, 150, 180, 137]);
    let mut bytes = std::io::Cursor::new(Vec::new());
    image::RgbaImage::from_pixel(3, 2, pixel)
        .write_to(&mut bytes, image::ImageFormat::WebP)
        .unwrap();
    let raster = raster_bytes(bytes.into_inner()).unwrap();
    assert_eq!(
        (raster.width, raster.height, raster.mime),
        (3, 2, "image/png")
    );
    let decoded =
        image::load_from_memory_with_format(&raster.bytes, image::ImageFormat::Png).unwrap();
    assert_eq!(*decoded.to_rgba8().get_pixel(2, 1), pixel);
}

#[cfg(all(test, feature = "raster"))]
#[test]
fn remote_rasters_require_decodable_png_or_jpeg_with_bounded_dimensions() {
    use image::{ImageFormat, RgbImage};
    for format in [ImageFormat::Png, ImageFormat::Jpeg] {
        let mut bytes = std::io::Cursor::new(Vec::new());
        RgbImage::new(2, 1).write_to(&mut bytes, format).unwrap();
        let raster = raster_bytes(bytes.into_inner()).unwrap();
        assert_eq!((raster.width, raster.height), (2, 1));
        assert!(raster.decodes());
    }
    let mut bytes = std::io::Cursor::new(Vec::new());
    RgbImage::new(4097, 1)
        .write_to(&mut bytes, ImageFormat::Png)
        .unwrap();
    assert!(raster_bytes(bytes.into_inner()).is_none());
    assert!(raster_bytes(b"<svg/>".to_vec()).is_none());
    assert!(raster_bytes(b"\x89PNG\r\n\x1a\n".to_vec()).is_none());
}

pub fn remote_key(uri: &str) -> Option<&str> {
    let key = uri.strip_prefix("unikit-image:")?;
    (key.len() == 32 && key.bytes().all(|b| b.is_ascii_hexdigit())).then_some(key)
}

pub fn relative(uri: &str) -> Option<&str> {
    let name = uri.strip_prefix("file:///assets/")?;
    (name.len() <= 512
        && name.split('/').all(|part| {
            !part.is_empty()
                && part != "."
                && part != ".."
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-@".contains(&b))
        }))
    .then_some(name)
}

#[cfg(unix)]
pub fn open(root: &Path, name: &str) -> Option<File> {
    use rustix::fs::{Mode, OFlags, open, openat};
    let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK;
    let dir = flags | OFlags::DIRECTORY;
    let parent = open(
        root.parent()?,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
    )
    .ok()?;
    let mut fd = openat(parent, root.file_name()?, dir, Mode::empty()).ok()?;
    let mut parts = name.split('/').peekable();
    while let Some(part) = parts.next() {
        let mode = if parts.peek().is_some() { dir } else { flags };
        fd = openat(fd, part, mode, Mode::empty()).ok()?;
    }
    Some(fd.into())
}

#[cfg(windows)]
pub fn open(root: &Path, name: &str) -> Option<File> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    const OPEN_REPARSE_POINT: u32 = 0x00200000;
    const BACKUP_SEMANTICS: u32 = 0x02000000;
    const REPARSE_POINT: u32 = 0x400;
    const SHARE_READ: u32 = 1;
    let mut parents = Vec::new();
    let mut path = root.parent()?.canonicalize().ok()?;
    let parts = std::iter::once(root.file_name()?).chain(name.split('/').map(std::ffi::OsStr::new));
    let mut parts = parts.peekable();
    while let Some(part) = parts.next() {
        path.push(part);
        let handle = File::options()
            .read(true)
            .share_mode(SHARE_READ)
            .custom_flags(OPEN_REPARSE_POINT | BACKUP_SEMANTICS)
            .open(&path)
            .ok()?;
        let metadata = handle.metadata().ok()?;
        if metadata.file_attributes() & REPARSE_POINT != 0 {
            return None;
        }
        if parts.peek().is_none() {
            return metadata.is_file().then_some(handle);
        }
        if !metadata.is_dir() {
            return None;
        }
        parents.push(handle);
    }
    None
}

#[cfg(not(any(unix, windows)))]
pub fn open(_: &Path, _: &str) -> Option<File> {
    None
}
