use super::*;
use std::os::unix::fs::symlink;
use tempfile::tempdir;

fn call(root: &Path, name: &str, batch: Value) -> Result<Value> {
    let input = SqlRequest {
        name: name.into(),
        batch: batch.to_string(),
    };
    Ok(serde_json::from_str(&request(root, input)?.json).unwrap())
}

#[test]
fn visit_roundtrip_and_claim_are_isolated_and_persistent() {
    let first = tempdir().unwrap();
    let second = tempdir().unwrap();
    let name = "field-visits.db";
    let note = "서울'); DELETE FROM visits; --";
    let created = call(first.path(), name, json!([
        ["CREATE TABLE IF NOT EXISTS visits (id TEXT PRIMARY KEY NOT NULL, shop TEXT, amount REAL, note TEXT, error TEXT, sync TEXT CHECK(sync IN ('pending','syncing')), visited_at TEXT);", []],
        ["CREATE INDEX IF NOT EXISTS idx_created ON visits (visited_at DESC);\n", []],
        ["INSERT INTO visits VALUES(?,?,?,?,?,'pending',datetime('now'))", ["v", "shop", 2.5, note, null]],
        ["SELECT * FROM visits WHERE date(visited_at, 'localtime') = date('now', 'localtime') ORDER BY visited_at DESC", []],
        ["SELECT typeof(?) AS i, typeof(?) AS b, typeof(?) AS r, typeof(?) AS t, typeof(?) AS n", [3, true, 2.5, "3", null]]
    ])).unwrap();
    assert_eq!(
        created[2],
        json!({"insertId":1, "rowsAffected":1, "rows":[]})
    );
    assert_eq!(created[3]["rowsAffected"], 0);
    assert_eq!(created[3]["rows"][0]["note"], note);
    assert_eq!(
        created[4]["rows"][0],
        json!({"i":"integer","b":"integer","r":"real","t":"text","n":"null"})
    );
    let claim = json!([[
        "UPDATE visits SET sync = 'syncing', error = NULL WHERE id = ? AND sync IN ('pending','failed')",
        ["v"]
    ]]);
    for count in [1, 0] {
        let claimed = call(first.path(), name, claim.clone()).unwrap();
        assert_eq!(claimed[0]["rowsAffected"], count);
    }
    assert!(call(second.path(), name, claim.clone()).is_err());
    assert!(call(first.path(), "another.db", claim).is_err());
}

#[test]
fn denied_statements_and_bad_values_roll_back_the_whole_batch() {
    let dir = tempdir().unwrap();
    let run = |batch| call(dir.path(), "example", batch);
    let target = dir.path().join("escape");
    run(json!([["CREATE TABLE items(id INTEGER PRIMARY KEY)", []]])).unwrap();
    for sql in [
        "INSERT INTO items VALUES(1)",
        "SELECT ?",
        "SELECT 1; SELECT 2",
        "SELECT 1\0; DELETE FROM items",
        "COMMIT",
        "ROLLBACK",
        "SAVEPOINT evil",
        "END TRANSACTION",
        "PRAGMA writable_schema=ON",
        "PRAGMA temp_store_directory='/tmp'",
        "PRAGMA journal_mode=WAL",
        "PRAGMA database_list",
        "SELECT * FROM pragma_database_list",
        "SELECT load_extension('bad')",
        "SELECT x'FF'",
        "SELECT 1e999",
        "CREATE VIRTUAL TABLE foobar USING fts5(text)",
        "ATTACH ':memory:' AS aux",
        "DETACH aux",
        &format!("AtTaCh /* test */ DATABASE '{}' AS aux", target.display()),
        &format!("VACUUM main INTO '{}'", target.display()),
    ] {
        assert!(
            run(json!([["INSERT INTO items VALUES(1)", []], [sql, []]])).is_err(),
            "{sql}"
        );
        assert!(!target.exists());
        assert_eq!(
            run(json!([["SELECT count(*) AS n FROM items", []]])).unwrap()[0]["rows"][0]["n"],
            0,
            "{sql}"
        );
    }
    for value in [json!([]), json!({}), json!(9007199254740992_u64)] {
        assert!(run(json!([["SELECT ?", [value]]])).is_err());
    }
}

#[test]
fn no_paths_uris_or_linked_database_files() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    for name in [
        "",
        ".",
        "..",
        "../outside",
        "a/b",
        "/tmp/test",
        "file:x",
        ":memory:",
        "db?mode=rwc",
        "db\0",
        "a\\b",
    ] {
        assert!(call(root, name, json!([])).is_err(), "{name}");
    }
    let target = root.join("other");
    std::fs::write(&target, b"secret").unwrap();
    for suffix in ["", "-journal", "-shm", "-wal"] {
        let path = root.join(format!("rustra-sqlite-test.db{suffix}"));
        symlink(&target, &path).unwrap();
        assert!(call(root, "test", json!([])).is_err());
        std::fs::remove_file(&path).unwrap();
        std::fs::hard_link(&target, &path).unwrap();
        assert!(call(root, "test", json!([])).is_err());
        std::fs::remove_file(&path).unwrap();
    }
    assert_eq!(std::fs::read(target).unwrap(), b"secret");
}
