#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn main() {}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use serde_json::{Value, json};
    use std::{
        path::PathBuf,
        time::{Duration, Instant},
    };
    use unikit_clay_mobile::Mobile;

    let root = PathBuf::from(std::env::args_os().nth(1).ok_or("Missing SDK directory")?);
    let library = root.join(if cfg!(target_os = "android") {
        "liblynx_clay_windowless.so"
    } else {
        "libLynxClayWindowless.dylib"
    });
    let icu = root.join("icudtl.dat");
    let open = || {
        Mobile::open(
            320,
            240,
            #[cfg(feature = "standalone")]
            None,
            #[cfg(feature = "standalone")]
            root.clone(),
            &library,
            icu.to_str().unwrap(),
        )
    };
    let commit = |revision, color: &str| {
        json!({"type":"commit", "revision":revision, "tree":[{
            "tag":4, "kind":"view", "attrs":{}, "children":[], "click":cfg!(feature = "standalone"),
            "style":format!("width:150px;height:80px;background-color:{color};")
        }]})
        .to_string()
    };
    for _ in 0..3 {
        drop(open()?);
        let mut pending = open()?;
        pending.handle(&commit(1, "#167353"))?;
        drop(pending);
        let mut host = open()?;
        assert!(open().is_err());
        if !cfg!(feature = "standalone") {
            for kind in [
                "editor",
                "wheel",
                "animated",
                "storage",
                "network",
                "imageSize",
                "scrollTo",
            ] {
                assert!(host.handle(&json!({"type":kind}).to_string()).is_err());
            }
            let invalid = commit(1, "#167353").replace("\"view\"", "\"input\"");
            assert!(host.handle(&invalid).is_err());
        }
        host.handle(&commit(1, "#167353"))?;
        let deadline = Instant::now() + Duration::from_secs(15);
        let (mut measured, mut sent, mut updated) = (false, false, false);
        loop {
            if Instant::now() >= deadline {
                return Err("Missing Clay layout, click or frame".into());
            }
            let response = host.handle(r#"{"type":"tick"}"#)?;
            if response.is_empty() {
                std::thread::sleep(Duration::from_millis(2));
                continue;
            }
            let batch: Value = serde_json::from_str(&response)?;
            for event in batch["events"].as_array().unwrap() {
                if event["type"] == "layout" && event["revision"] == 1 {
                    if cfg!(feature = "standalone") {
                        assert_eq!(event["boxes"][0], json!([4, 0, 0, 150, 80]));
                    } else {
                        assert_eq!(event, &json!({"type":"layout", "revision":1}));
                    }
                    measured = true;
                }
                if event["type"] == "click" {
                    assert!(cfg!(feature = "standalone") && sent && !updated && event["tag"] == 4);
                    updated = true;
                    host.handle(&commit(2, "#2350ba"))?;
                }
            }
            if !host.pixels().is_empty() {
                assert_eq!(host.pixels().len(), 320 * 240);
                let pixel = host.pixels()[32 * 320 + 32];
                if measured && !sent && pixel == 0xff167353 {
                    sent = true;
                    let click = host.handle(r#"{"type":"click","x":32,"y":32}"#);
                    if cfg!(feature = "standalone") {
                        click?;
                    } else {
                        assert!(click.is_err());
                        host.handle(&commit(2, "#2350ba"))?;
                        updated = true;
                    }
                }
                if updated && pixel == 0xff2350ba {
                    break;
                }
            }
        }
    }
    println!("CLAY_LIFECYCLE_OK");
    Ok(())
}
