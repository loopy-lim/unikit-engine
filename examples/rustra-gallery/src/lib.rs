use base64::{Engine, engine::general_purpose::STANDARD};
use image::{ImageFormat, ImageReader};
use rustix::fs::{Dir, Mode, OFlags, open, openat};
use std::collections::BTreeSet;
use std::ffi::CStr;
use std::fs::File;
use std::io::{Cursor, Read, Write};
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use unikit_bridge::prelude::*;

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct GalleryRequest {
    operation: String,
    ids: Vec<String>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct GalleryResult {
    json: String,
}

fn photo(dir: &File, name: &CStr, budget: &mut usize) -> Option<serde_json::Value> {
    let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK;
    let mut file = File::from(openat(dir, name, flags, Mode::empty()).ok()?);
    let info = file.metadata().ok()?;
    if !info.is_file() || info.nlink() != 1 || info.len() > 4 * 1024 * 1024 {
        return None;
    }
    let mut data = vec![0; info.len() as usize];
    file.read_exact(&mut data).ok()?;
    let reader = ImageReader::new(Cursor::new(&data))
        .with_guessed_format()
        .ok()?;
    let format = reader.format()?;
    if !matches!(format, ImageFormat::Png | ImageFormat::Jpeg) {
        return None;
    }
    let (width, height) = reader.into_dimensions().ok()?;
    if width > 4096 || height > 4096 || width * height > 8_388_608 {
        return None;
    }
    let pixels = image::load_from_memory_with_format(&data, format).ok()?;
    let mut png = Cursor::new(Vec::new());
    pixels
        .thumbnail(256, 256)
        .write_to(&mut png, ImageFormat::Png)
        .ok()?;
    let bytes = png.into_inner();
    *budget = budget.checked_sub(bytes.len())?;
    let name = name.to_str().ok()?;
    Some(serde_json::json!({
        "id": name, "name": name, "folder": "Photos", "path": format!("Photos/{name}"),
        "mimeType": format.to_mime_type(), "size": info.len(), "width": width, "height": height,
        "timestamp": info.mtime().saturating_mul(1000),
        "uri": format!("data:image/png;base64,{}", STANDARD.encode(bytes))
    }))
}

fn gallery(root: &Path, input: GalleryRequest) -> Result<serde_json::Value> {
    let dir = open(
        root.join("Photos"),
        OFlags::DIRECTORY | OFlags::RDONLY | OFlags::NOFOLLOW,
        Mode::empty(),
    )
    .map(File::from);
    if input.operation == "permission" {
        return Ok(serde_json::json!(if dir.is_ok() {
            "limited"
        } else {
            "denied"
        }));
    }
    let dir = dir.map_err(|_| UnikitError::internal("No access to imported photos"))?;
    if input.operation == "list" {
        let entries =
            Dir::read_from(&dir).map_err(|_| UnikitError::internal("Cannot list photos"))?;
        let mut budget = 1024 * 1024;
        let mut photos = Vec::new();
        for entry in entries.take(512) {
            let entry = entry.map_err(|_| UnikitError::internal("Cannot read directory"))?;
            let name = entry.file_name();
            if !name.to_bytes().starts_with(b".")
                && let Some(item) = photo(&dir, name, &mut budget)
            {
                photos.push(item);
            }
            if photos.len() == 32 || budget == 0 {
                break;
            }
        }
        photos.sort_by_key(|p| std::cmp::Reverse(p["timestamp"].as_i64()));
        return Ok(serde_json::Value::Array(photos));
    }
    let path = root.join("favorites.json");
    let failure = || UnikitError::internal("Cannot access favorites");
    let mut favorites: BTreeSet<String> = match open(
        &path,
        OFlags::RDONLY | OFlags::NONBLOCK | OFlags::NOFOLLOW,
        Mode::empty(),
    ) {
        Ok(fd) => {
            let file = File::from(fd);
            let info = file.metadata().map_err(|_| failure())?;
            if !info.is_file() || info.nlink() != 1 || info.len() > 65536 {
                return Err(failure());
            }
            serde_json::from_reader(file.take(65537)).map_err(|_| failure())?
        }
        Err(rustix::io::Errno::NOENT) => BTreeSet::new(),
        Err(_) => return Err(failure()),
    };
    if input.operation != "favorites" {
        if !matches!(input.operation.as_str(), "add" | "remove" | "toggle") || input.ids.len() > 32
        {
            return Err(UnikitError::invalid_args(
                "Invalid gallery operation or batch",
            ));
        }
        for id in input.ids {
            if id.is_empty() || id.len() > 255 || id.contains('/') || id.starts_with('.') {
                return Err(UnikitError::invalid_args("Invalid photo ID"));
            }
            match input.operation.as_str() {
                "remove" => {
                    favorites.remove(&id);
                }
                "toggle" if favorites.remove(&id) => (),
                "toggle" | "add" => {
                    favorites.insert(id);
                }
                _ => return Err(UnikitError::invalid_args("Unknown gallery operation")),
            }
        }
        let bytes = serde_json::to_vec(&favorites).map_err(|_| failure())?;
        if bytes.len() > 65536 {
            return Err(failure());
        }
        let mut tmp = tempfile::NamedTempFile::new_in(root).map_err(|_| failure())?;
        tmp.write_all(&bytes)
            .and_then(|_| tmp.as_file().sync_all())
            .map_err(|_| failure())?;
        tmp.persist(path).map_err(|_| failure())?;
        File::open(root)
            .and_then(|d| d.sync_all())
            .map_err(|_| failure())?;
    }
    Ok(serde_json::json!(favorites))
}

#[command]
pub fn linux_gallery(input: GalleryRequest) -> Result<GalleryResult> {
    let dir = std::env::var_os("UNIKIT_ENGINE_APP_DATA")
        .ok_or_else(|| UnikitError::internal("Missing app storage"))?;
    Ok(GalleryResult {
        json: gallery(Path::new(&dir), input)?.to_string(),
    })
}

pub fn register_commands(builder: PackageBuilder) -> PackageBuilder {
    register!(builder, linux_gallery)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn imported_files_only_and_durable_favorites() {
        let root = tempfile::tempdir().unwrap();
        let photos = root.path().join("Photos");
        let command = |operation: &str, ids: &[&str]| {
            gallery(
                root.path(),
                GalleryRequest {
                    operation: operation.into(),
                    ids: ids.iter().map(|s| s.to_string()).collect(),
                },
            )
        };
        assert_eq!(command("permission", &[]).unwrap(), "denied");
        symlink(root.path(), &photos).unwrap();
        assert_eq!(command("permission", &[]).unwrap(), "denied");
        assert!(command("list", &[]).is_err());
        std::fs::remove_file(&photos).unwrap();
        std::fs::create_dir(&photos).unwrap();
        assert_eq!(command("permission", &[]).unwrap(), "limited");
        let png = photos.join("sample.png");
        image::RgbImage::new(8, 6).save(&png).unwrap();
        symlink(&png, photos.join("alias.png")).unwrap();
        std::fs::write(photos.join("broken.png"), b"not a PNG").unwrap();
        let outside = root.path().join("other.png");
        std::fs::copy(&png, &outside).unwrap();
        std::fs::hard_link(&outside, photos.join("linked.png")).unwrap();
        let list = command("list", &[]).unwrap();
        assert_eq!(list.as_array().unwrap().len(), 1);
        assert_eq!(list[0]["name"], "sample.png");
        assert_eq!(list[0]["width"], 8);
        assert!(command("add", &["../bad"]).is_err());
        assert!(command("delete", &[]).is_err());
        command("toggle", &["sample.png"]).unwrap();
        assert_eq!(
            command("favorites", &[]).unwrap(),
            serde_json::json!(["sample.png"])
        );
        assert_eq!(
            command("remove", &["sample.png"]).unwrap(),
            serde_json::json!([])
        );
    }
}
