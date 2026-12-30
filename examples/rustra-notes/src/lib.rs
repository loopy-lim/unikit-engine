use rustix::fs::OFlags;
use std::fs::OpenOptions;
use std::io::{self, Read, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::PathBuf;
use unikit_bridge::prelude::*;

const LIMIT: usize = 1_048_576;

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct NotesRequest {}

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct NotesDocument {
    json: String,
}

fn directory() -> Result<PathBuf> {
    std::env::var_os("UNIKIT_ENGINE_APP_DATA")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute() && dir.parent().is_some())
        .ok_or_else(|| UnikitError::internal("Missing application storage"))
}

fn validate(json: &str) -> Result<()> {
    if json.len() > LIMIT || serde_json::from_str::<Vec<serde::de::IgnoredAny>>(json).is_err() {
        return Err(UnikitError::invalid_args(
            "Expected a notes array of at most 1 MiB",
        ));
    }
    Ok(())
}

#[command]
pub fn load_notes(_: NotesRequest) -> Result<NotesDocument> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32)
        .open(directory()?.join("notes.json"));
    let file = match file {
        Ok(file) => file,
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            return Ok(NotesDocument { json: "[]".into() });
        }
        Err(_) => return Err(UnikitError::internal("Cannot open notes")),
    };
    let info = file
        .metadata()
        .map_err(|_| UnikitError::internal("Cannot inspect notes"))?;
    if !info.is_file() || info.nlink() != 1 || info.len() > LIMIT as u64 {
        return Err(UnikitError::internal("Invalid notes file"));
    }
    let mut json = String::new();
    file.take(LIMIT as u64 + 1)
        .read_to_string(&mut json)
        .map_err(|_| UnikitError::internal("Cannot read notes"))?;
    validate(&json)?;
    Ok(NotesDocument { json })
}

#[command]
pub fn save_notes(input: NotesDocument) -> Result<NotesRequest> {
    validate(&input.json)?;
    let dir = directory()?;
    let mut file = tempfile::NamedTempFile::new_in(&dir)
        .map_err(|_| UnikitError::internal("Cannot create notes file"))?;
    file.write_all(input.json.as_bytes())
        .and_then(|_| file.as_file().sync_all())
        .map_err(|_| UnikitError::internal("Cannot write notes"))?;
    file.persist(dir.join("notes.json"))
        .map_err(|_| UnikitError::internal("Cannot replace notes"))?;
    std::fs::File::open(&dir)
        .and_then(|directory| directory.sync_all())
        .map_err(|_| UnikitError::internal("Cannot sync notes directory"))?;
    Ok(NotesRequest {})
}

pub fn register_commands(builder: PackageBuilder) -> PackageBuilder {
    register!(builder, load_notes, save_notes)
}
