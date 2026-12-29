use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    io::{self, Write},
    path::Path,
};

const LIMIT: usize = 6 * 1024 * 1024;
type Entries = BTreeMap<String, String>;

fn invalid() -> io::Error {
    io::Error::other("Invalid storage operation")
}

fn string(value: &Value) -> io::Result<&str> {
    value.as_str().ok_or_else(invalid)
}

fn merge(old: &mut Value, new: Value, depth: u8) -> io::Result<()> {
    if depth > 64 {
        return Err(invalid());
    }
    match (old, new) {
        (Value::Object(old), Value::Object(new)) => {
            for (key, value) in new {
                merge(old.entry(key).or_insert(Value::Null), value, depth + 1)?;
            }
        }
        (old, value) => *old = value,
    }
    Ok(())
}

fn load(file: &Path) -> io::Result<Entries> {
    match file.symlink_metadata() {
        Ok(info) if info.is_file() && info.len() <= LIMIT as u64 => {
            Ok(serde_json::from_slice(&fs::read(file)?)?)
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Entries::new()),
        _ => Err(invalid()),
    }
}

fn save(file: &Path, entries: &Entries) -> io::Result<()> {
    let bytes = serde_json::to_vec(entries)?;
    if bytes.len() > LIMIT {
        return Err(invalid());
    }
    let temp = file.with_extension(format!("{}.tmp", std::process::id()));
    let mut out = fs::File::create_new(&temp)?;
    let result = out
        .write_all(&bytes)
        .and_then(|_| out.sync_all())
        .and_then(|_| fs::rename(&temp, file));
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

fn run(root: &Path, msg: &Value) -> io::Result<Value> {
    if !root.is_absolute() || !root.symlink_metadata()?.is_dir() {
        return Err(invalid());
    }
    let file = root.join("unikit-storage.json");
    let mut entries = load(&file)?;
    let op = string(&msg["op"])?;
    let batch = msg["batch"].as_array().ok_or_else(invalid)?;
    if batch.len() > 8192 {
        return Err(invalid());
    }
    match op {
        "clear" => entries.clear(),
        "getAllKeys" => return Ok(json!(entries.keys().collect::<Vec<_>>())),
        "multiGet" => {
            let mut remaining = LIMIT;
            let mut result = Vec::with_capacity(batch.len());
            for item in batch {
                let key = string(item)?;
                let value = entries.get(key);
                remaining = remaining
                    .checked_sub(key.len() + value.map_or(0, String::len))
                    .ok_or_else(invalid)?;
                result.push(json!([key, value]));
            }
            return Ok(Value::Array(result));
        }
        "multiRemove" => {
            for item in batch {
                entries.remove(string(item)?);
            }
        }
        "multiSet" | "multiMerge" => {
            for pair in batch {
                let [key, value] = pair.as_array().ok_or_else(invalid)?.as_slice() else {
                    return Err(invalid());
                };
                let (key, value) = (string(key)?, string(value)?);
                if op == "multiMerge"
                    && let Some(previous) = entries.get_mut(key)
                {
                    let mut merged = serde_json::from_str(previous)?;
                    merge(&mut merged, serde_json::from_str(value)?, 0)?;
                    *previous = serde_json::to_string(&merged)?;
                } else {
                    entries.insert(key.into(), value.into());
                }
            }
        }
        _ => return Err(invalid()),
    }
    save(&file, &entries)?;
    Ok(Value::Null)
}

pub fn reply(root: Option<&Path>, msg: &Value) -> String {
    let result = root.ok_or_else(invalid).and_then(|root| run(root, msg));
    json!({"type":"storage","id":msg["id"],"ok":result.is_ok(),"value":result.ok()}).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_mobile_storage_persists_merges_and_rejects_partial_writes() {
        let root = std::env::temp_dir().join(format!("unikit-storage-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let call = |op: &str, batch| run(&root, &json!({"op":op,"batch":batch}));
        call(
            "multiSet",
            json!([["한글", "🚆"], ["item", "{\"count\":1}"]]),
        )
        .unwrap();
        call("multiMerge", json!([["item", "{\"name\":1}"]])).unwrap();
        assert!(call("multiSet", json!([["한글", "uncommitted"], ["bad", false]])).is_err());
        assert_eq!(
            call("multiGet", json!(["한글", "missing", "item"])).unwrap(),
            json!([
                ["한글", "🚆"],
                ["missing", null],
                ["item", "{\"count\":1,\"name\":1}"]
            ])
        );
        call("multiRemove", json!(["item"])).unwrap();
        assert_eq!(call("getAllKeys", json!([])).unwrap(), json!(["한글"]));
        call("clear", json!([])).unwrap();
        assert_eq!(call("getAllKeys", json!([])).unwrap(), json!([]));
        fs::remove_dir_all(root).unwrap();
    }
}
