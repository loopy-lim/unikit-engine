use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use unikit_bridge::prelude::*;

const FILE: &str = "rustra-mmkv.sqlite3";

#[derive(Serialize, Deserialize, JsonSchema, Default)]
pub struct MmkvRequest {
    operation: String,
    id: String,
    key: String,
    kind: String,
    data: String,
}

#[derive(Serialize, Deserialize, JsonSchema, Default)]
pub struct MmkvResult {
    found: bool,
    kind: String,
    data: String,
    keys: Vec<String>,
    count: f64,
    bytes: f64,
}

fn valid_value(kind: &str, data: &str) -> bool {
    match kind {
        "boolean" => matches!(data, "true" | "false"),
        "number" => data.parse::<f64>().is_ok(),
        "string" => true,
        "buffer" => data.len() % 2 == 0 && data.bytes().all(|b| b.is_ascii_hexdigit()),
        _ => false,
    }
}

fn execute(path: &Path, request: MmkvRequest) -> rusqlite::Result<MmkvResult> {
    let MmkvRequest {
        operation,
        id,
        key,
        kind,
        data,
    } = request;
    let mut out = MmkvResult::default();
    let mut flags = OpenFlags::SQLITE_OPEN_NOFOLLOW | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    flags |= match operation.as_str() {
        "open" => OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
        "exists" | "get" | "keys" | "stats" => OpenFlags::SQLITE_OPEN_READ_ONLY,
        _ => OpenFlags::SQLITE_OPEN_READ_WRITE,
    };
    let mut db = Connection::open_with_flags(path, flags)?;
    db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;")?;
    match operation.as_str() {
        "open" => {
            let tx = db.transaction()?;
            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS stores(id TEXT PRIMARY KEY);
                CREATE TABLE IF NOT EXISTS entries(
                    store TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
                    key TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL,
                    PRIMARY KEY(store,key)) WITHOUT ROWID;",
            )?;
            tx.execute("INSERT OR IGNORE INTO stores VALUES (?)", [&id])?;
            tx.commit()?;
        }
        "exists" => {
            out.found = db
                .prepare("SELECT 1 FROM stores WHERE id=?")?
                .exists([&id])?
        }
        "delete" => out.found = db.execute("DELETE FROM stores WHERE id=?", [&id])? != 0,
        "get" => {
            if let Some((kind, data)) = db
                .query_row(
                    "SELECT kind,data FROM entries WHERE store=? AND key=?",
                    [&id, &key],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?
            {
                out.found = true;
                out.kind = kind;
                out.data = data;
            }
        }
        "set" | "compare" => {
            db.execute(
                "INSERT INTO entries VALUES (?1,?2,?3,?4)
                ON CONFLICT(store,key) DO UPDATE SET kind=?3,data=?4
                WHERE ?5 OR kind<>?3 OR data<>?4",
                params![id, key, kind, data, operation == "set"],
            )?;
        }
        "remove" => {
            out.found = db.execute("DELETE FROM entries WHERE store=? AND key=?", [&id, &key])? != 0
        }
        "keys" | "clear" => {
            let sql = if operation == "clear" {
                "DELETE FROM entries WHERE store=? RETURNING key"
            } else {
                "SELECT key FROM entries WHERE store=? ORDER BY key"
            };
            out.keys = db
                .prepare(sql)?
                .query_map([&id], |row| row.get(0))?
                .collect::<rusqlite::Result<_>>()?;
        }
        "stats" => {
            (out.count, out.bytes) = db.query_row(
                "SELECT count(*),total(length(CAST(key AS BLOB)) + CASE kind
                WHEN 'number' THEN 8 WHEN 'boolean' THEN 1 WHEN 'buffer' THEN length(data)/2
                ELSE length(CAST(data AS BLOB)) END) FROM entries WHERE store=?",
                [&id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
        }
        "import" => {
            out.keys = db.prepare("INSERT INTO entries SELECT ?1,key,kind,data FROM entries WHERE store=?2
                ON CONFLICT(store,key) DO UPDATE SET kind=excluded.kind,data=excluded.data RETURNING key")?
                .query_map([&id, &key], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?;
        }
        "trim" => db.execute_batch("VACUUM")?,
        _ => return Err(rusqlite::Error::InvalidQuery),
    }
    Ok(out)
}

fn storage(root: &Path, request: MmkvRequest) -> Result<MmkvResult> {
    if !root.is_absolute() || root.parent().is_none() {
        return Err(UnikitError::internal("Missing application storage"));
    }
    if request.id.is_empty()
        || (matches!(request.operation.as_str(), "set" | "compare")
            && (request.key.is_empty() || !valid_value(&request.kind, &request.data)))
    {
        return Err(UnikitError::invalid_args("Invalid MMKV id, key or value"));
    }
    let path = root.join(FILE);
    match path.symlink_metadata() {
        Ok(meta) if meta.is_file() && meta.nlink() == 1 => (),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            if matches!(request.operation.as_str(), "exists" | "delete") {
                return Ok(MmkvResult::default());
            }
        }
        _ => return Err(UnikitError::internal("Invalid MMKV database file")),
    }
    execute(&path, request).map_err(|_| UnikitError::internal("MMKV SQLite operation failed"))
}

#[command]
pub fn mmkv_storage(request: MmkvRequest) -> Result<MmkvResult> {
    let root = std::env::var_os("UNIKIT_ENGINE_APP_DATA")
        .map(PathBuf::from)
        .ok_or_else(|| UnikitError::internal("Missing application storage"))?;
    storage(&root, request)
}

pub fn register_commands(builder: PackageBuilder) -> PackageBuilder {
    register!(builder, mmkv_storage)
}

#[cfg(test)]
mod tests;
