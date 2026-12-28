use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    env,
    fs::{self, DirBuilder, File},
    io::{self, ErrorKind},
    os::unix::{fs::DirBuilderExt, fs::MetadataExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, ExitCode},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    format: u32,
    id: String,
    app: String,
    files: BTreeMap<String, String>,
}

fn valid_id(id: &str) -> bool {
    id.len() <= 253
        && id.contains('.')
        && id.split('.').all(|s| {
            (1..=63).contains(&s.len())
                && !s.starts_with('-')
                && !s.ends_with('-')
                && s.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

fn valid_library(name: &str) -> bool {
    name.strip_prefix("host-lib/libstd-")
        .and_then(|file| file.strip_suffix(".so"))
        .is_some_and(|key| key.len() == 16 && key.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn validate(root: &Path) -> io::Result<Manifest> {
    let invalid = || io::Error::from(ErrorKind::InvalidData);
    let meta = root.join("manifest.json");
    let stat = meta.symlink_metadata()?;
    if !stat.is_file() || stat.len() > 8 * 1024 * 1024 {
        return Err(invalid());
    }
    let mut manifest: Manifest = serde_json::from_slice(&fs::read(meta)?)?;
    let required = ["rn-host", "start", "app.bundle.js", "app.aot"];
    if manifest.format != 1
        || !valid_id(&manifest.id)
        || manifest.app.trim().is_empty()
        || manifest.app.len() > 1024
        || manifest.app.chars().any(char::is_control)
        || !required
            .iter()
            .all(|&name| manifest.files.contains_key(name))
        || manifest.files.keys().filter(|s| valid_library(s)).count() != 1
        || manifest.files.keys().any(|s| {
            !required.contains(&s.as_str()) && !valid_library(s) && !s.starts_with("assets/")
        })
    {
        return Err(invalid());
    }
    let mut dirs = vec![root.to_owned()];
    while let Some(dir) = dirs.pop() {
        for item in fs::read_dir(dir)? {
            let item = item?;
            let path = item.path();
            let name = path
                .strip_prefix(root)
                .ok()
                .and_then(Path::to_str)
                .ok_or_else(invalid)?;
            let kind = item.file_type()?;
            if kind.is_dir()
                && (name == "assets" || name == "host-lib" || name.starts_with("assets/"))
            {
                dirs.push(path);
                continue;
            }
            if !kind.is_file() {
                return Err(invalid());
            }
            if name == "manifest.json" {
                continue;
            }
            let expected = manifest.files.remove(name).ok_or_else(invalid)?;
            let mut hash = Sha256::new();
            io::copy(&mut File::open(path)?, &mut hash)?;
            if format!("{:x}", hash.finalize()) != expected {
                return Err(invalid());
            }
        }
    }
    if !manifest.files.is_empty() {
        return Err(invalid());
    }
    Ok(manifest)
}

fn storage(id: &str) -> io::Result<PathBuf> {
    let absolute = |key| {
        env::var_os(key)
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
    };
    let base = absolute("XDG_DATA_HOME")
        .or_else(|| absolute("HOME").map(|p| p.join(".local/share")))
        .ok_or(ErrorKind::NotFound)?;
    DirBuilder::new()
        .mode(0o700)
        .recursive(true)
        .create(&base)?;
    let uid = unsafe { libc::geteuid() };
    let mut dir = base;
    for component in ["unikit-desktop", "packages", id] {
        dir.push(component);
        if let Err(e) = DirBuilder::new().mode(0o700).create(&dir)
            && e.kind() != ErrorKind::AlreadyExists
        {
            return Err(e);
        }
        let stat = dir.symlink_metadata()?;
        if !stat.is_dir()
            || stat.uid() != uid
            || stat.mode() & 0o022 != 0
            || (component == id && stat.mode() & 0o077 != 0)
        {
            return Err(ErrorKind::PermissionDenied.into());
        }
    }
    let db = dir.join("storage.sqlite");
    match db.symlink_metadata() {
        Ok(stat) if stat.is_file() && stat.uid() == uid && stat.nlink() == 1 => Ok(db),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(db),
        _ => Err(ErrorKind::PermissionDenied.into()),
    }
}

fn launch() -> Result<(), &'static str> {
    if env::args_os().len() != 1 {
        return Err("The packaged app takes no arguments");
    }
    let mut root = env::current_exe().map_err(|_| "Cannot locate package")?;
    root.pop();
    let root = root.to_str().ok_or("Package path must be UTF-8")?;
    let manifest = validate(Path::new(root)).map_err(|_| "Invalid or incomplete package")?;
    File::open("/usr/share/fonts/liberation/LiberationSans-Regular.ttf")
        .map_err(|_| "Install the Liberation Sans system font before launching")?;
    let db = storage(&manifest.id).map_err(|_| "Cannot prepare private app storage")?;
    let mut host = Command::new(Path::new(root).join("rn-host"));
    for (key, _) in env::vars_os() {
        if ["FB_", "UNIKIT_", "BUN_", "JSC_", "LD_", "NODE_"]
            .iter()
            .any(|prefix| key.as_encoded_bytes().starts_with(prefix.as_bytes()))
        {
            host.env_remove(key);
        }
    }
    host.current_dir(root)
        .env("FB_APP", manifest.app)
        .env("FB_BUNDLE_PATH", format!("{root}/app.bundle.js"))
        .env("FB_STORAGE_PATH", db)
        .env("FB_NATIVE_ANIMATED", "1")
        .arg(format!("--aot-program-file={root}/app.aot"));
    Err(match host.exec().kind() {
        ErrorKind::PermissionDenied => "Packaged runtime is not executable",
        _ => "Cannot start packaged runtime",
    })
}

fn main() -> ExitCode {
    match launch() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("unikit-desktop: {message}");
            ExitCode::FAILURE
        }
    }
}
