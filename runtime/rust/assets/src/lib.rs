use std::{fs::File, io::Read, path::Path};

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
