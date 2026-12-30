use super::*;
use std::os::unix::fs::symlink;

fn run(root: &Path, operation: &str, path: &str, data: &str) -> io::Result<DocumentResult> {
    document(
        root,
        DocumentRequest {
            operation: operation.into(),
            path: path.into(),
            data: data.into(),
        },
    )
}

#[test]
fn bounded_binary_roundtrip_and_failed_replacement() {
    let root = tempfile::tempdir().unwrap();
    let file = "/Documents/기록.bin";
    let call = |op, data: &str| run(root.path(), op, file, data);
    let encoded = STANDARD.encode(vec![255; LIMIT]);
    assert!(!call("exists", "").unwrap().exists);
    call("write", &encoded).unwrap();
    assert!(call("write", "!").is_err());
    assert!(call("write", &STANDARD.encode(vec![0; LIMIT + 1])).is_err());
    assert_eq!(call("read", "").unwrap().data, encoded);
    call("write", "").unwrap();
    assert_eq!(call("read", "").unwrap().data, "");
    call("unlink", "").unwrap();
    assert!(call("read", "").is_err());
}

#[test]
fn refuses_aliases_and_paths_outside_documents() {
    let root = tempfile::tempdir().unwrap();
    let outside = root.path().join("outside");
    fs::write(&outside, "original").unwrap();
    let folder = root.path().join("Documents");
    symlink(root.path(), &folder).unwrap();
    assert!(run(root.path(), "read", "/Documents/outside", "").is_err());
    fs::remove_file(&folder).unwrap();
    fs::create_dir(&folder).unwrap();
    symlink(&outside, folder.join("link")).unwrap();
    fs::hard_link(&outside, folder.join("hard")).unwrap();
    for path in [
        "/Documents/../outside",
        "/Documents//outside",
        "/Documents/link",
        "/Documents/hard",
        "/outside",
        "/Documents/.",
    ] {
        for op in ["read", "write", "unlink", "exists"] {
            assert!(run(root.path(), op, path, "").is_err(), "{op} {path}");
        }
    }
    assert_eq!(fs::read_to_string(outside).unwrap(), "original");
}
