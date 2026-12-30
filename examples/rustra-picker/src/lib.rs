use ashpd::desktop::file_chooser::{FileFilter, SelectedFiles};
use base64::{Engine, engine::general_purpose::STANDARD};
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader};
use rustix::fs::OFlags;
use std::cell::RefCell;
use std::fs::OpenOptions;
use std::io::{Cursor, Read};
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::time::{Duration, Instant};
use unikit_bridge::prelude::*;

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct PickRequest {
    start: bool,
    width: u32,
    height: u32,
}

#[derive(Default, Serialize, Deserialize, JsonSchema)]
pub struct PickResult {
    status: String,
    width: u32,
    height: u32,
    size: u32,
    data: String,
}

impl PickResult {
    fn state(status: &str) -> Self {
        Self {
            status: status.into(),
            ..Default::default()
        }
    }
}

fn decode(path: &Path, request: &PickRequest) -> Option<PickResult> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32)
        .open(path)
        .ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut input = Vec::new();
    const MAX: u64 = 4 * 1024 * 1024;
    file.take(MAX + 1).read_to_end(&mut input).ok()?;
    if input.len() > MAX as usize {
        return None;
    }
    let format = image::guess_format(&input).ok()?;
    if !matches!(format, ImageFormat::Png | ImageFormat::Jpeg) {
        return None;
    }
    let mut decoder = ImageReader::with_format(Cursor::new(&input), format)
        .into_decoder()
        .ok()?;
    let (width, height) = decoder.dimensions();
    if width > 4096 || height > 4096 || width * height > 8_388_608 {
        return None;
    }
    let orientation = decoder.orientation().ok()?;
    let mut image = DynamicImage::from_decoder(decoder).ok()?;
    image.apply_orientation(orientation);
    let (width, height) = (image.width(), image.height());
    let w = if request.width == 0 {
        width
    } else {
        request.width.min(width)
    };
    let h = if request.height == 0 {
        height
    } else {
        request.height.min(height)
    };
    if w < width || h < height {
        image = image.thumbnail(w, h);
    }
    let mut output = Cursor::new(Vec::new());
    image.write_to(&mut output, ImageFormat::Png).ok()?;
    if output.position() > 700 * 1024 {
        return None;
    }
    Some(PickResult {
        status: "selected".into(),
        width: image.width(),
        height: image.height(),
        size: output.position() as u32,
        data: STANDARD.encode(output.into_inner()),
    })
}

async fn select() -> ashpd::Result<SelectedFiles> {
    let connection = ashpd::zbus::Connection::session().await?;
    SelectedFiles::open_file()
        .connection(Some(connection))
        .title("Select a photo")
        .multiple(false)
        .directory(false)
        .filter(
            FileFilter::new("PNG / JPEG")
                .mimetype("image/png")
                .mimetype("image/jpeg"),
        )
        .send()
        .await?
        .response()
}

fn choose(request: PickRequest) -> PickResult {
    let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        return PickResult::state("error");
    };
    let selection =
        runtime.block_on(async { tokio::time::timeout(Duration::from_secs(180), select()).await });
    drop(runtime);
    match selection {
        Ok(Ok(files)) if files.uris().len() == 1 => url::Url::parse(files.uris()[0].as_str())
            .ok()
            .filter(|uri| {
                uri.scheme() == "file"
                    && uri.host().is_none()
                    && uri.query().is_none()
                    && uri.fragment().is_none()
            })
            .and_then(|uri| uri.to_file_path().ok())
            .and_then(|path| decode(&path, &request))
            .unwrap_or_else(|| PickResult::state("invalid")),
        Ok(Err(ashpd::Error::Response(ashpd::desktop::ResponseError::Cancelled))) => {
            PickResult::state("cancelled")
        }
        _ => PickResult::state("error"),
    }
}

struct Pending {
    result: Receiver<PickResult>,
    deadline: Instant,
}

thread_local! {
    static CURRENT: RefCell<Option<Pending>> = const { RefCell::new(None) };
}

#[command]
pub fn linux_pick_photo(request: PickRequest) -> Result<PickResult> {
    CURRENT.with_borrow_mut(|current| {
        if request.start {
            if current.is_some() {
                return Err(UnikitError::internal("Photo picker is busy"));
            }
            static WORKERS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
            let permit = WORKERS
                .try_acquire()
                .map_err(|_| UnikitError::internal("Photo picker workers unavailable"))?;
            let (tx, rx) = mpsc::sync_channel(1);
            std::thread::Builder::new()
                .spawn(move || {
                    let _permit = permit;
                    let _ = tx.send(choose(request));
                })
                .map_err(|_| UnikitError::internal("Cannot open the photo picker"))?;
            *current = Some(Pending {
                result: rx,
                deadline: Instant::now() + Duration::from_secs(185),
            });
        }
        let pending = current
            .as_ref()
            .ok_or_else(|| UnikitError::internal("No active photo picker"))?;
        let result = match pending.result.try_recv() {
            Err(TryRecvError::Empty) if Instant::now() < pending.deadline => {
                return Ok(PickResult::state("pending"));
            }
            Err(_) => PickResult::state("error"),
            Ok(result) => result,
        };
        *current = None;
        Ok(result)
    })
}

pub fn register_commands(builder: PackageBuilder) -> PackageBuilder {
    register!(builder, linux_pick_photo)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::symlink;

    #[test]
    fn stalled_worker_cannot_deliver_after_timeout() {
        let (tx, result) = mpsc::sync_channel(1);
        CURRENT.with_borrow_mut(|slot| {
            *slot = Some(Pending {
                result,
                deadline: Instant::now(),
            })
        });
        let result = linux_pick_photo(PickRequest {
            start: false,
            width: 0,
            height: 0,
        })
        .unwrap();
        assert_eq!(result.status, "error");
        assert!(tx.send(PickResult::state("selected")).is_err());
        CURRENT.with_borrow(|slot| assert!(slot.is_none()));
    }

    #[test]
    fn only_bounded_local_rasters_become_inline_png() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("photo.jpg");
        let request = PickRequest {
            start: true,
            width: 16,
            height: 0,
        };
        image::RgbImage::new(64, 32).save(&path).unwrap();
        let photo = decode(&path, &request).unwrap();
        let bytes = STANDARD.decode(photo.data).unwrap();
        assert_eq!(bytes.len(), photo.size as usize);
        assert_eq!(image::guess_format(&bytes).unwrap(), ImageFormat::Png);
        assert_eq!((photo.width, photo.height), (16, 8));
        let link = dir.path().join("link");
        symlink(&path, &link).unwrap();
        assert!(decode(&link, &request).is_none());
        image::RgbImage::new(4097, 1).save(&path).unwrap();
        assert!(decode(&path, &request).is_none());
        fs::write(&path, b"not an image").unwrap();
        assert!(decode(&path, &request).is_none());
        assert!(decode(dir.path(), &request).is_none());
    }
}
