#[cfg(test)]
mod tests;

use crate::Node;
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};
use std::{
    collections::HashMap,
    fs::Metadata,
    io::{Cursor, Read},
    path::{Path, PathBuf},
    sync::Arc,
};
use tiny_skia::{IntSize, Pixmap};

const MAX_IMAGES: usize = 64;
pub use unikit_assets::read_asset;
use unikit_assets::{MAX_BYTES, open, relative, remote_key};
const MAX_SIDE: u32 = 4096;
const MAX_PIXELS: u64 = 8 * 1024 * 1024;
const CACHE_ENTRIES: usize = 128;
const CACHE_BYTES: u64 = 32 * 1024 * 1024;

#[derive(Default)]
pub struct ImageCache {
    remote_root: Option<PathBuf>,
    memory: HashMap<String, Vec<u8>>,
    entries: Vec<Entry>,
    bytes: u64,
}

struct Entry {
    root: PathBuf,
    name: String,
    identity: Option<Identity>,
    pixmap: Arc<Pixmap>,
}

impl ImageCache {
    pub fn set_remote_root(&mut self, root: PathBuf) {
        self.remote_root = root.is_absolute().then_some(root);
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.bytes = 0;
    }

    pub fn store_remote(&mut self, uri: &str, bytes: Vec<u8>) -> Option<(u32, u32)> {
        let key = remote_key(uri)?;
        if self.memory.contains_key(key)
            || self.memory.len() >= CACHE_ENTRIES
            || bytes.is_empty()
            || bytes.len() > MAX_BYTES as usize
            || self.memory.values().map(Vec::len).sum::<usize>() + bytes.len()
                > CACHE_BYTES as usize
        {
            return None;
        }
        let pixmap = Budget::new().decode_pixels(&bytes)?;
        let size = (pixmap.width(), pixmap.height());
        self.memory.insert(key.to_owned(), bytes);
        self.put(Path::new(""), key, None, pixmap);
        Some(size)
    }

    pub fn forget_remote(&mut self, uri: &str) {
        if let Some(key) = remote_key(uri) {
            self.memory.remove(key);
            if let Some(i) = self
                .entries
                .iter()
                .position(|e| e.identity.is_none() && e.name == key)
            {
                self.remove(i);
            }
        }
    }

    pub fn asset_size(&mut self, assets: &Path, uri: &str) -> Option<(u32, u32)> {
        if !assets.is_absolute() {
            return None;
        }
        let pixmap = Budget::new().decode(self, assets, uri)?;
        Some((pixmap.width(), pixmap.height()))
    }

    fn get(&mut self, root: &Path, name: &str, identity: Option<Identity>) -> Option<Arc<Pixmap>> {
        let index = self
            .entries
            .iter()
            .position(|entry| entry.root == root && entry.name == name)?;
        if self.entries[index].identity != identity {
            self.remove(index);
            return None;
        }
        let entry = self.entries.remove(index);
        let pixmap = Arc::clone(&entry.pixmap);
        self.entries.push(entry);
        Some(pixmap)
    }

    fn put(&mut self, root: &Path, name: &str, identity: Option<Identity>, pixmap: Arc<Pixmap>) {
        self.bytes += 4 * pixels(&pixmap);
        self.entries.push(Entry {
            root: root.to_path_buf(),
            name: name.into(),
            identity,
            pixmap,
        });
        while self.entries.len() > CACHE_ENTRIES || self.bytes > CACHE_BYTES {
            self.remove(0);
        }
    }

    fn remove(&mut self, index: usize) {
        self.bytes -= 4 * pixels(&self.entries.remove(index).pixmap);
    }
}

pub fn asset_size(assets: &Path, uri: &str) -> Option<(u32, u32)> {
    ImageCache::default().asset_size(assets, uri)
}

pub(super) fn load(
    nodes: &mut [Node],
    assets: Option<&Path>,
    cache: &mut ImageCache,
) -> Vec<(i32, u32, u32)> {
    let mut images = Vec::new();
    Budget::new().visit(cache, nodes, assets, &mut images);
    images
}

struct Budget {
    files: usize,
    bytes: u64,
    pixels: u64,
}

impl Budget {
    fn new() -> Self {
        Self {
            files: MAX_IMAGES,
            bytes: 32 * 1024 * 1024,
            pixels: 16 * 1024 * 1024,
        }
    }

    fn visit(
        &mut self,
        cache: &mut ImageCache,
        nodes: &mut [Node],
        assets: Option<&Path>,
        images: &mut Vec<(i32, u32, u32)>,
    ) {
        for node in nodes {
            if node.name == "RCTImageView" {
                node.image = (|| {
                    let [source] = node.props["source"].as_array()?.as_slice() else {
                        return None;
                    };
                    if !source["headers"].is_null()
                        || !source["body"].is_null()
                        || (!source["method"].is_null() && source["method"] != "GET")
                    {
                        return None;
                    }
                    let uri = source["uri"].as_str()?;
                    let root = if remote_key(uri).is_some() {
                        Path::new("")
                    } else {
                        assets?
                    };
                    self.decode(cache, root, uri)
                })();
                let (width, height) = node
                    .image
                    .as_ref()
                    .map_or((0, 0), |p| (p.width(), p.height()));
                images.push((node.tag, width, height));
            }
            self.visit(cache, &mut node.children, assets, images);
        }
    }

    fn decode(&mut self, cache: &mut ImageCache, root: &Path, uri: &str) -> Option<Arc<Pixmap>> {
        let remote;
        let (root, name) = if let Some(key) = remote_key(uri) {
            if let Some(bytes) = cache.memory.get(key) {
                self.files = self.files.checked_sub(1)?;
                self.bytes = self.bytes.checked_sub(bytes.len() as u64)?;
                let root = Path::new("");
                if let Some(pixmap) = cache.get(root, key, None) {
                    self.pixels = self.pixels.checked_sub(pixels(&pixmap))?;
                    return Some(pixmap);
                }
                let pixmap = self.decode_pixels(cache.memory.get(key)?)?;
                cache.put(root, key, None, Arc::clone(&pixmap));
                return Some(pixmap);
            }
            remote = cache.remote_root.clone()?;
            (remote.as_path(), key)
        } else {
            (root, relative(uri)?)
        };
        self.files = self.files.checked_sub(1)?;
        let file = open(root, name)?;
        let metadata = file.metadata().ok()?;
        let size = metadata.len();
        if !metadata.is_file() || size == 0 || size > MAX_BYTES {
            return None;
        }
        self.bytes = self.bytes.checked_sub(size)?;
        let identity = Some(Identity::new(&metadata));
        if let Some(pixmap) = cache.get(root, name, identity) {
            self.pixels = self.pixels.checked_sub(pixels(&pixmap))?;
            return Some(pixmap);
        }
        let mut bytes = vec![0; size as usize];
        file.take(size).read_exact(&mut bytes).ok()?;
        let pixmap = self.decode_pixels(&bytes)?;
        cache.put(root, name, identity, Arc::clone(&pixmap));
        Some(pixmap)
    }

    fn decode_pixels(&mut self, bytes: &[u8]) -> Option<Arc<Pixmap>> {
        let format = image::guess_format(bytes).ok()?;
        if !matches!(format, ImageFormat::Png | ImageFormat::Jpeg) {
            return None;
        }
        let mut limits = Limits::default();
        limits.max_image_width = Some(MAX_SIDE);
        limits.max_image_height = Some(MAX_SIDE);
        limits.max_alloc = Some(64 * 1024 * 1024);
        let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
        reader.limits(limits);
        let decoder = reader.into_decoder().ok()?;
        let (width, height) = decoder.dimensions();
        let count = u64::from(width) * u64::from(height);
        if count > MAX_PIXELS {
            return None;
        }
        self.pixels = self.pixels.checked_sub(count)?;
        let mut rgba = DynamicImage::from_decoder(decoder)
            .ok()?
            .into_rgba8()
            .into_raw();
        for pixel in rgba.as_chunks_mut::<4>().0 {
            let alpha = u16::from(pixel[3]);
            for channel in &mut pixel[..3] {
                *channel = ((u16::from(*channel) * alpha + 127) / 255) as u8;
            }
        }
        Some(Arc::new(Pixmap::from_vec(
            rgba,
            IntSize::from_wh(width, height)?,
        )?))
    }
}

fn pixels(pixmap: &Pixmap) -> u64 {
    u64::from(pixmap.width()) * u64::from(pixmap.height())
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Identity {
    size: u64,
    #[cfg(unix)]
    file: (u64, u64),
    #[cfg(unix)]
    modified: (i64, i64),
    #[cfg(unix)]
    changed: (i64, i64),
    #[cfg(windows)]
    created: u64,
    #[cfg(windows)]
    modified: u64,
    #[cfg(not(any(unix, windows)))]
    file: (),
    #[cfg(not(any(unix, windows)))]
    modified: (),
}

impl Identity {
    #[cfg(unix)]
    fn new(metadata: &Metadata) -> Self {
        use std::os::unix::fs::MetadataExt;
        Self {
            size: metadata.len(),
            file: (metadata.dev(), metadata.ino()),
            modified: (metadata.mtime(), metadata.mtime_nsec()),
            changed: (metadata.ctime(), metadata.ctime_nsec()),
        }
    }

    #[cfg(windows)]
    fn new(metadata: &Metadata) -> Self {
        use std::os::windows::fs::MetadataExt;
        Self {
            size: metadata.len(),
            created: metadata.creation_time(),
            modified: metadata.last_write_time(),
        }
    }

    #[cfg(not(any(unix, windows)))]
    fn new(metadata: &Metadata) -> Self {
        Self {
            size: metadata.len(),
            file: (),
            modified: (),
        }
    }
}
