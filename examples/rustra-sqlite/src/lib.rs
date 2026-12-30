use rusqlite::config::DbConfig;
use rusqlite::hooks::{Action, AuthAction, AuthContext, Authorization};
use rusqlite::limits::Limit;
use rusqlite::types::{Value as Bind, ValueRef};
use rusqlite::{Batch, Connection, OpenFlags, params_from_iter};
use serde_json::{Value, json};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use unikit_bridge::prelude::*;

#[cfg(test)]
mod tests;

const LIMIT: usize = 4 * 1024 * 1024;
const SAFE_INTEGER: u64 = (1 << 53) - 1;

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct SqlRequest {
    name: String,
    batch: String,
}

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct SqlResponse {
    json: String,
}

fn database(root: &Path, name: &str) -> Result<PathBuf> {
    if !root.is_absolute()
        || root.parent().is_none()
        || name.len() > 128
        || !name.starts_with(|c: char| c.is_ascii_alphanumeric())
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    {
        return Err(UnikitError::invalid_args(
            "Invalid SQLite database name or storage",
        ));
    }
    let file = format!("rustra-sqlite-{name}.db");
    for suffix in ["", "-journal", "-wal", "-shm"] {
        match root.join(format!("{file}{suffix}")).symlink_metadata() {
            Ok(info) if info.is_file() && info.nlink() == 1 => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            _ => return Err(UnikitError::internal("Unsafe SQLite file")),
        }
    }
    Ok(root.join(file))
}

fn authorize(ctx: AuthContext<'_>) -> Authorization {
    use AuthAction::*;
    match ctx.action {
        CreateTable { .. }
        | CreateIndex { .. }
        | DropTable { .. }
        | DropIndex { .. }
        | Read { .. }
        | Insert { .. }
        | Update { .. }
        | Delete { .. }
        | Select
        | Reindex { .. } => Authorization::Allow,
        Function { function_name }
            if matches!(
                function_name.to_ascii_lowercase().as_str(),
                "count"
                    | "date"
                    | "datetime"
                    | "time"
                    | "strftime"
                    | "julianday"
                    | "unixepoch"
                    | "coalesce"
                    | "ifnull"
                    | "nullif"
                    | "length"
                    | "lower"
                    | "upper"
                    | "trim"
                    | "substr"
                    | "like"
                    | "glob"
                    | "sum"
                    | "avg"
                    | "max"
                    | "min"
                    | "abs"
                    | "round"
                    | "typeof"
            ) =>
        {
            Authorization::Allow
        }
        _ => Authorization::Deny,
    }
}

fn bind(value: Value) -> rusqlite::Result<Bind> {
    Ok(match value {
        Value::Null => Bind::Null,
        Value::String(s) => Bind::Text(s),
        Value::Bool(b) => Bind::Integer(b.into()),
        Value::Number(n) if n.is_f64() => Bind::Real(n.as_f64().unwrap()),
        Value::Number(n) => Bind::Integer(
            n.as_i64()
                .filter(|i| i.unsigned_abs() <= SAFE_INTEGER)
                .ok_or(rusqlite::Error::InvalidQuery)?,
        ),
        _ => return Err(rusqlite::Error::InvalidQuery),
    })
}

fn query(
    db: &Connection,
    sql: &str,
    params: Vec<Value>,
    budget: &mut usize,
) -> rusqlite::Result<Value> {
    let mut batch = Batch::new(db, sql);
    let mut stmt = batch.next()?.ok_or(rusqlite::Error::InvalidQuery)?;
    if batch.next()?.is_some() {
        return Err(rusqlite::Error::MultipleStatement);
    }
    let columns: Vec<_> = stmt.column_names().into_iter().map(str::to_owned).collect();
    let inserted = Arc::new(AtomicBool::new(false));
    let seen = inserted.clone();
    db.update_hook(Some(move |action, _: &str, _: &str, _: i64| {
        if action == Action::SQLITE_INSERT {
            seen.store(true, Ordering::Relaxed);
        }
    }));
    let before = db.total_changes();
    let args = params
        .into_iter()
        .map(bind)
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut cursor = stmt.query(params_from_iter(args))?;
    let mut rows = Vec::new();
    while let Some(row) = cursor.next()? {
        let mut object = serde_json::Map::new();
        for (i, key) in columns.iter().enumerate() {
            let cell = row.get_ref(i)?;
            let size = match cell {
                ValueRef::Text(bytes) => bytes.len(),
                _ => 16,
            };
            *budget = budget
                .checked_sub(key.len() + size + 32)
                .ok_or(rusqlite::Error::InvalidQuery)?;
            let value = match cell {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(n) if n.unsigned_abs() <= SAFE_INTEGER => n.into(),
                ValueRef::Real(n) if n.is_finite() => n.into(),
                ValueRef::Text(_) => Value::String(row.get(i)?),
                _ => return Err(rusqlite::Error::InvalidQuery),
            };
            object.insert(key.clone(), value);
        }
        rows.push(Value::Object(object));
    }
    drop(cursor);
    let changes = if before == db.total_changes() {
        0
    } else {
        db.changes()
    };
    let mut result = json!({"rows": rows, "rowsAffected": changes});
    if inserted.load(Ordering::Relaxed) {
        let id = db.last_insert_rowid();
        if id.unsigned_abs() > SAFE_INTEGER {
            return Err(rusqlite::Error::InvalidQuery);
        }
        result["insertId"] = id.into();
    }
    Ok(result)
}

fn run(path: &Path, statements: Vec<(String, Vec<Value>)>) -> rusqlite::Result<String> {
    let mut db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    db.set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)?;
    db.execute_batch(
        "PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY;",
    )?;
    db.set_limit(Limit::SQLITE_LIMIT_LENGTH, LIMIT as i32);
    db.set_limit(Limit::SQLITE_LIMIT_ATTACHED, 0);
    db.set_limit(Limit::SQLITE_LIMIT_COLUMN, 256);
    let mut ticks = 0;
    db.progress_handler(
        1000,
        Some(move || {
            ticks += 1;
            ticks > 10_000
        }),
    );
    let tx = db.transaction()?;
    tx.authorizer(Some(authorize));
    let mut budget = LIMIT;
    let result = statements
        .into_iter()
        .map(|(sql, args)| query(&tx, &sql, args, &mut budget))
        .collect::<rusqlite::Result<Vec<_>>>();
    tx.authorizer(None::<fn(AuthContext<'_>) -> Authorization>);
    let json = Value::Array(result?).to_string();
    if json.len() > LIMIT {
        return Err(rusqlite::Error::InvalidQuery);
    }
    tx.commit()?;
    Ok(json)
}

fn request(root: &Path, input: SqlRequest) -> Result<SqlResponse> {
    let path = database(root, &input.name)?;
    let invalid = || UnikitError::invalid_args("Invalid SQLite batch");
    if input.batch.len() > LIMIT {
        return Err(invalid());
    }
    let statements: Vec<(String, Vec<Value>)> =
        serde_json::from_str(&input.batch).map_err(|_| invalid())?;
    if statements.len() > 1024 || statements.iter().any(|(sql, _)| sql.contains('\0')) {
        return Err(invalid());
    }
    let json = run(&path, statements).map_err(|e| UnikitError::internal(format!("SQLite: {e}")))?;
    Ok(SqlResponse { json })
}

pub fn execute(input: SqlRequest) -> Result<SqlResponse> {
    let root = std::env::var_os("UNIKIT_ENGINE_APP_DATA")
        .ok_or_else(|| UnikitError::internal("Missing application storage"))?;
    request(Path::new(&root), input)
}

#[command]
pub fn linux_sqlite(input: SqlRequest) -> Result<SqlResponse> {
    execute(input)
}

pub fn register_commands(builder: PackageBuilder) -> PackageBuilder {
    register!(builder, linux_sqlite)
}
