use base64::{Engine, engine::general_purpose::STANDARD};
use rustix::fs::OFlags;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::path::Path;
use unikit_bridge::prelude::*;

const LIMIT: usize = 512 * 1024;

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct DocumentRequest {
    operation: String,
    path: String,
    data: String,
}

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct DocumentResult {
    missing: bool,
    exists: bool,
    data: String,
}

fn document(root: &Path, request: DocumentRequest) -> io::Result<DocumentResult> {
    let invalid = || io::Error::other("Expected a regular file directly under /Documents");
    let name = request
        .path
        .strip_prefix("/Documents/")
        .ok_or_else(invalid)?;
    if matches!(name, "" | "." | "..") || name.contains(['/', '\0']) || name.starts_with(".unikit-")
    {
        return Err(invalid());
    }
    let folder = root.join("Documents");
    match fs::DirBuilder::new().mode(0o700).create(&folder) {
        Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
        _ => {}
    }
    let dir = OpenOptions::new()
        .read(true)
        .custom_flags((OFlags::DIRECTORY | OFlags::NOFOLLOW).bits() as i32)
        .open(folder)?;
    let base = format!("/proc/self/fd/{}", dir.as_raw_fd());
    let path = Path::new(&base).join(name);
    let exists = match fs::symlink_metadata(&path) {
        Ok(m) if m.is_file() && m.nlink() == 1 => true,
        Ok(_) => return Err(invalid()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => false,
        Err(e) => return Err(e),
    };
    let mut result = DocumentResult {
        missing: false,
        exists,
        data: String::new(),
    };
    match request.operation.as_str() {
        "exists" => (),
        "read" => {
            let file = File::options()
                .read(true)
                .custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32)
                .open(path)?;
            let m = file.metadata()?;
            if !m.is_file() || m.nlink() != 1 {
                return Err(invalid());
            }
            let mut bytes = Vec::new();
            file.take(LIMIT as u64 + 1).read_to_end(&mut bytes)?;
            if bytes.len() > LIMIT {
                return Err(io::Error::other("Document too large"));
            }
            result.data = STANDARD.encode(bytes);
        }
        "write" => {
            if request.data.len() > LIMIT.div_ceil(3) * 4 {
                return Err(io::Error::other("Document too large"));
            }
            let bytes = STANDARD.decode(request.data).map_err(io::Error::other)?;
            if bytes.len() > LIMIT {
                return Err(io::Error::other("Document too large"));
            }
            let mut file = tempfile::Builder::new()
                .prefix(".unikit-")
                .tempfile_in(base)?;
            file.write_all(&bytes)?;
            file.as_file().sync_all()?;
            file.persist(path)?;
            dir.sync_all()?;
            result.exists = true;
        }
        "unlink" => {
            fs::remove_file(path)?;
            dir.sync_all()?;
            result.exists = false;
        }
        _ => return Err(io::Error::other("Unsupported document operation")),
    }
    Ok(result)
}

#[command]
pub fn document_file(input: DocumentRequest) -> Result<DocumentResult> {
    let root = std::env::var_os("UNIKIT_ENGINE_APP_DATA")
        .filter(|p| Path::new(p).is_absolute())
        .ok_or_else(|| UnikitError::internal("Missing app data directory"))?;
    match document(Path::new(&root), input) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(DocumentResult {
            missing: true,
            exists: false,
            data: String::new(),
        }),
        result => result.map_err(|e| UnikitError::internal(e.to_string())),
    }
}

pub fn register_commands(builder: PackageBuilder) -> PackageBuilder {
    register!(builder, document_file)
}

#[cfg(test)]
mod tests;
