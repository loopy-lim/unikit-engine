use super::*;
use std::fs;
use tempfile::tempdir;

fn request(operation: &str, id: &str, key: &str) -> MmkvRequest {
    MmkvRequest {
        operation: operation.into(),
        id: id.into(),
        key: key.into(),
        ..Default::default()
    }
}

#[test]
fn reopens_typed_values_and_isolates_stores_and_apps() {
    let first = tempdir().unwrap();
    let second = tempdir().unwrap();
    let id = "../test' ?";
    let run = |op, key| storage(first.path(), request(op, id, key)).unwrap();
    assert!(!run("exists", "").found);
    assert!(!first.path().join(FILE).exists());
    run("open", "");
    assert!(run("exists", "").found);
    for (key, kind, data) in [
        ("a", "number", "-0"),
        ("b", "boolean", "false"),
        ("c", "buffer", "00ff"),
        ("d", "string", "한\0글"),
    ] {
        for op in ["set", "compare"] {
            storage(
                first.path(),
                MmkvRequest {
                    kind: kind.into(),
                    data: data.into(),
                    ..request(op, id, key)
                },
            )
            .unwrap();
        }
        let value = run("get", key);
        assert!(value.found);
        assert_eq!(value.kind, kind);
        assert_eq!(value.data, data);
    }
    assert_eq!(run("stats", "").bytes, 22.0);
    assert_eq!(run("stats", "").count, 4.0);
    assert!(
        !storage(second.path(), request("exists", id, ""))
            .unwrap()
            .found
    );
    let other = |op, key| storage(first.path(), request(op, "other", key)).unwrap();
    other("open", "");
    assert!(!other("get", "b").found);
    assert_eq!(other("import", id).keys.len(), 4);
    assert!(run("remove", "a").found);
    assert!(!run("remove", "a").found);
    assert_eq!(run("keys", "").keys, ["b", "c", "d"]);
    assert_eq!(run("clear", "").keys.len(), 3);
    assert!(run("keys", "").keys.is_empty());
    assert!(run("exists", "").found);
    assert!(other("delete", "").found);
    assert!(!other("delete", "").found);
    other("open", "");
    assert!(other("keys", "").keys.is_empty());
    run("trim", "");
}

#[test]
fn rejects_malformed_writes_and_unsafe_or_corrupt_files() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let open = || storage(root, request("open", "test", ""));
    for (kind, data) in [
        ("buffer", "f"),
        ("boolean", "0"),
        ("number", "bad"),
        ("object", "{}"),
    ] {
        assert!(
            storage(
                root,
                MmkvRequest {
                    kind: kind.into(),
                    data: data.into(),
                    ..request("set", "test", "k")
                }
            )
            .is_err()
        );
    }
    assert!(storage(Path::new("."), request("open", "test", "")).is_err());
    let target = root.join("other");
    fs::write(&target, b"").unwrap();
    let file = root.join(FILE);
    std::os::unix::fs::symlink(&target, &file).unwrap();
    assert!(open().is_err());
    fs::remove_file(&file).unwrap();
    fs::hard_link(&target, &file).unwrap();
    assert!(open().is_err());
    assert_eq!(fs::metadata(&target).unwrap().len(), 0);
    fs::remove_file(&file).unwrap();
    fs::write(&file, b"not a database").unwrap();
    assert!(open().is_err());
    assert_eq!(fs::read(&file).unwrap(), b"not a database");
}
