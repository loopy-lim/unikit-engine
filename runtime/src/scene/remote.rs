use super::{MAX_IMAGE_BYTES, Probe, Scene, borrowed, decode_image};
use reqwest::{Client, Url};
use std::{
    ffi::c_void,
    panic::{AssertUnwindSafe, catch_unwind},
    sync::Arc,
};

pub(super) fn permitted(uri: &str) -> bool {
    if uri.len() > 8192
        || !(uri.starts_with("https://") || uri.starts_with("http://"))
        || uri
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == '\\')
    {
        return false;
    }
    let Ok(url) = Url::parse(uri) else {
        return false;
    };
    url.username().is_empty()
        && url.password().is_none()
        && url.has_host()
        && (url.scheme() == "https"
            || (matches!(url.host_str(), Some("127.0.0.1" | "[::1]"))
                && url.port().is_some_and(|port| {
                    port != 0
                        && std::env::var("UNIKIT_DESKTOP_IMAGE_LOOPBACK_PORT")
                            .ok()
                            .as_deref()
                            == Some(&port.to_string())
                })))
}

pub(crate) async fn fetch(client: Client, uri: &str) -> Option<skia_safe::Image> {
    let mut response = client.get(uri).send().await.ok()?;
    if response.status() != reqwest::StatusCode::OK
        || response
            .content_length()
            .is_some_and(|len| len > MAX_IMAGE_BYTES as u64)
    {
        return None;
    }
    let mime = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)?
        .to_str()
        .ok()?
        .split(';')
        .next()?
        .trim()
        .to_ascii_lowercase();
    let format = super::image::extension(&mime)?;
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if chunk.len() > MAX_IMAGE_BYTES - data.len() {
            return None;
        }
        data.extend_from_slice(&chunk);
    }
    decode_image(format, &data)
}

#[repr(C)]
#[derive(Default)]
struct Ready {
    epoch: u64,
    generation: u64,
    transaction: u64,
    tag: i32,
    width: i32,
    height: i32,
}
const _: () = assert!(size_of::<Ready>() == 40);

impl Ready {
    fn send(&self) -> Result<(), &'static str> {
        unsafe extern "C" {
            fn fb_image_complete(result: *const Ready) -> i32;
        }
        if unsafe { fb_image_complete(self) } == 0 {
            Ok(())
        } else {
            Err("Image queue closed")
        }
    }
}

impl Scene {
    pub(crate) fn pending_images(&self) -> impl Iterator<Item = &Arc<str>> {
        self.nodes
            .values()
            .filter_map(|node| node.pending_image.as_ref().map(|(_, uri)| uri))
    }

    pub(crate) fn query_cached(&mut self, uri: &str, token: u64) -> Result<bool, &'static str> {
        let Some(image) = self.images.get(uri, 0, |_| None) else {
            return Ok(false);
        };
        Ready {
            transaction: token,
            width: image.pixels.width(),
            height: image.pixels.height(),
            ..Default::default()
        }
        .send()?;
        Ok(true)
    }

    pub(crate) fn finish_image(
        &mut self,
        uri: &str,
        pixels: Option<skia_safe::Image>,
        queries: Vec<u64>,
    ) -> Result<(), &'static str> {
        let image = self
            .images
            .get(uri, super::image_cache::Cache::BUDGET, |_| pixels);
        let (width, height) = image
            .as_ref()
            .map_or((0, 0), |r| (r.pixels.width(), r.pixels.height()));
        for token in queries {
            Ready {
                transaction: token,
                width,
                height,
                ..Default::default()
            }
            .send()?;
        }
        for (&tag, node) in &mut self.nodes {
            if let Some((transaction, _)) =
                node.pending_image.take_if(|(_, pending)| &**pending == uri)
            {
                node.image = image.clone();
                Ready {
                    epoch: self.epoch,
                    generation: node.data.generation,
                    transaction,
                    tag,
                    width,
                    height,
                }
                .send()?;
            }
        }
        Ok(())
    }
}

#[unsafe(no_mangle)]
unsafe extern "C" fn fb_image_query(ctx: *mut c_void, token: u64, uri: *const u8, len: u32) -> i32 {
    if ctx.is_null() || !ctx.cast::<Probe>().is_aligned() || token == 0 || len > 8192 {
        return 1;
    }
    catch_unwind(AssertUnwindSafe(|| {
        let host = unsafe { &*ctx.cast::<Probe>() };
        let Some(uri) = (unsafe { borrowed(uri, len) })
            .and_then(|s| str::from_utf8(s).ok())
            .filter(|s| permitted(s))
        else {
            return 1;
        };
        if host
            .window
            .as_ref()
            .is_some_and(|w| w.image_query(token, uri.into()))
        {
            0
        } else {
            2
        }
    }))
    .unwrap_or(3)
}
