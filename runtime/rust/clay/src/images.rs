use unikit_assets as files;

use crate::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use image::{ImageFormat, ImageReader};
use serde_json::Value;
use std::{io::Cursor, path::PathBuf};

struct Image {
    bytes: Vec<u8>,
    mime: &'static str,
    size: (u32, u32),
}

pub struct Assets {
    root: Option<PathBuf>,
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    cache: Option<PathBuf>,
    #[cfg(any(target_os = "android", target_os = "ios"))]
    remote: std::collections::HashMap<String, Vec<u8>>,
}

impl Assets {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    pub fn mobile(root: Option<PathBuf>) -> Self {
        Self {
            root,
            remote: Default::default(),
        }
    }

    #[cfg(any(target_os = "android", target_os = "ios"))]
    pub fn store(&mut self, uri: &str, data: &str) {
        if let Some(key) = files::remote_key(uri)
            && self.remote.len() < 128
            && let Ok(bytes) = STANDARD.decode(data)
            && bytes.len() <= files::MAX_BYTES as usize
            && self.remote.values().map(Vec::len).sum::<usize>() + bytes.len() <= 32 * 1024 * 1024
        {
            self.remote.insert(key.to_owned(), bytes);
        }
    }

    #[cfg(any(target_os = "android", target_os = "ios"))]
    pub fn forget(&mut self, uri: &str) {
        if let Some(key) = files::remote_key(uri) {
            self.remote.remove(key);
        }
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    pub fn new() -> Self {
        Self {
            root: std::env::args_os().nth(2).map(PathBuf::from),
            cache: std::env::var_os("UNIKIT_IMAGE_CACHE").map(PathBuf::from),
        }
    }

    fn load(&self, uri: &str, remaining: &mut usize) -> Option<Image> {
        let bytes = if let Some(key) = files::remote_key(uri) {
            #[cfg(any(target_os = "android", target_os = "ios"))]
            {
                self.remote
                    .get(key)
                    .filter(|bytes| bytes.len() <= *remaining)?
                    .clone()
            }
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            files::read_asset(
                self.cache.as_ref()?,
                &format!("file:///assets/{key}"),
                *remaining,
            )?
        } else {
            files::read_asset(self.root.as_ref()?, uri, *remaining)?
        };
        *remaining -= bytes.len();
        let format = image::guess_format(&bytes).ok()?;
        let mime = match format {
            ImageFormat::Png => "image/png",
            ImageFormat::Jpeg => "image/jpeg",
            _ => return None,
        };
        let (w, h) = ImageReader::with_format(Cursor::new(&bytes), format)
            .into_dimensions()
            .ok()?;
        if w == 0 || h == 0 || w > 4096 || h > 4096 || w * h > 8 * 1024 * 1024 {
            return None;
        }
        Some(Image {
            bytes,
            mime,
            size: (w, h),
        })
    }

    pub fn size(&self, uri: &Value) -> (u32, u32) {
        let mut budget = files::MAX_BYTES as usize;
        uri.as_str()
            .and_then(|uri| self.load(uri, &mut budget))
            .map_or((0, 0), |image| image.size)
    }

    pub fn prepare(&self, message: &mut Value) -> Result<()> {
        let mut remaining = 32 * 1024 * 1024;
        let mut pixels = 16 * 1024 * 1024;
        let mut stack: Vec<_> = message["tree"]
            .as_array_mut()
            .ok_or("Missing Clay tree")?
            .iter_mut()
            .rev()
            .collect();
        while let Some(node) = stack.pop() {
            if node["kind"] == "image" {
                let attrs = node["attrs"]
                    .as_object_mut()
                    .ok_or("Bad image attributes")?;
                attrs.remove("src");
                if remaining > 0
                    && pixels > 0
                    && let Some(uri) = node["uri"].as_str()
                    && let Some(image) = self.load(uri, &mut remaining)
                    && image.size.0 * image.size.1 <= pixels
                {
                    pixels -= image.size.0 * image.size.1;
                    node["attrs"]["src"] = Value::String(format!(
                        "data:{};base64,{}",
                        image.mime,
                        STANDARD.encode(&image.bytes)
                    ));
                }
            }
            stack.extend(
                node["children"]
                    .as_array_mut()
                    .ok_or("Missing Clay children")?
                    .iter_mut()
                    .rev(),
            );
        }
        Ok(())
    }
}

#[cfg(all(test, not(any(target_os = "android", target_os = "ios"))))]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn clay_only_receives_bounded_bundle_and_token_data() {
        let root = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        let key = "a113455679abcdef0123456789abcdef";
        let path = root.path().join("image.png");
        image::RgbaImage::new(5, 3).save(&path).unwrap();
        std::fs::copy(&path, cache.path().join(key)).unwrap();
        let assets = Assets {
            root: Some(root.path().into()),
            cache: Some(cache.path().into()),
        };
        let image = |uri: &str| json!({"kind":"image","uri":uri,"attrs":{"src":"https://example.org"},"children":[]});
        let mut message = json!({"tree":[image("file:///assets/image.png"),image(&format!("unikit-image:{key}")),image("file:///assets/../image.png"),image("https://example.org"),image("unikit-image:../image.png")]});
        assets.prepare(&mut message).unwrap();
        let tree = message["tree"].as_array().unwrap();
        assert_eq!(tree[0]["attrs"], tree[1]["attrs"]);
        assert!(
            tree[0]["attrs"]["src"]
                .as_str()
                .unwrap()
                .starts_with("data:image/png;base64,")
        );
        assert!(tree[2..].iter().all(|node| node["attrs"]["src"].is_null()));
        assert_eq!(assets.size(&json!("file:///assets/image.png")), (5, 3));
        let mut many = json!({"tree":vec![image("file:///assets/image.png");100]});
        assets.prepare(&mut many).unwrap();
        assert_eq!(
            many["tree"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|node| node["attrs"]["src"].is_string())
                .count(),
            100
        );
        let mut budget = std::fs::metadata(&path).unwrap().len() as usize;
        assert!(
            assets
                .load("file:///assets/image.png", &mut budget)
                .is_some()
        );
        assert_eq!(budget, 0);
        assert!(
            assets
                .load("file:///assets/image.png", &mut budget)
                .is_none()
        );
    }
}
