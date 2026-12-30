use base64::{Engine, engine::general_purpose::STANDARD};
use std::{
    env, fs,
    io::{self, Read, Seek, Write},
    os::unix::fs::PermissionsExt,
    process::Command,
    time::{Duration, Instant},
};
use unikit_bridge::prelude::*;

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Snapshot {
    html: String,
    width: u32,
    height: u32,
}

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct Picture {
    uri: String,
}

fn append(node: roxmltree::Node, depth: usize, out: &mut String) -> Option<()> {
    if depth > 32 {
        return None;
    }
    if node.is_text() {
        out.push_str(
            &node
                .text()?
                .replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;"),
        );
        return Some(());
    }
    let tag = node.tag_name().name();
    if !node.is_element()
        || node.namespaces().len() != 0
        || !matches!(
            tag,
            "html"
                | "body"
                | "div"
                | "span"
                | "p"
                | "br"
                | "b"
                | "strong"
                | "i"
                | "em"
                | "h1"
                | "h2"
                | "h3"
                | "pre"
                | "code"
                | "ul"
                | "ol"
                | "li"
        )
    {
        return None;
    }
    out.push('<');
    out.push_str(tag);
    for attr in node.attributes() {
        if attr.namespace().is_some() || attr.name() != "style" {
            return None;
        }
        out.push_str(" style=\"");
        for rule in attr
            .value()
            .split(';')
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let (name, value) = rule.split_once(':')?;
            let color = value.trim().strip_prefix('#')?;
            if !matches!(name.trim(), "color" | "background" | "background-color")
                || !matches!(color.len(), 3 | 6)
                || !color.bytes().all(|b| b.is_ascii_hexdigit())
            {
                return None;
            }
            out.push_str(name.trim());
            out.push_str(":#");
            out.push_str(color);
            out.push(';');
        }
        out.push('"');
    }
    out.push('>');
    if tag == "br" {
        return (!node.has_children()).then_some(());
    }
    for child in node.children() {
        append(child, depth + 1, out)?;
    }
    out.push_str("</");
    out.push_str(tag);
    out.push('>');
    Some(())
}

fn document(input: &Snapshot) -> Option<String> {
    if !(1..=1024).contains(&input.width)
        || !(1..=1024).contains(&input.height)
        || input.width * input.height > 175_000
        || input.html.len() > 32768
    {
        return None;
    }
    let wrapped = format!("<root>{}</root>", input.html);
    let doc = roxmltree::Document::parse_with_options(
        &wrapped,
        roxmltree::ParsingOptions {
            nodes_limit: 1024,
            allow_dtd: false,
            ..Default::default()
        },
    )
    .ok()?;
    let mut out = String::from(
        "<!doctype html><meta charset=utf-8><meta http-equiv=Content-Security-Policy content=\"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\"><style>body{margin:0;overflow:hidden}</style>",
    );
    for child in doc.root_element().children() {
        append(child, 1, &mut out)?;
    }
    (out.len() <= 131072).then_some(out)
}

fn render(html: &str, width: u32, height: u32) -> io::Result<Vec<u8>> {
    let xvfb = env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join("Xvfb"))
        .find(|path| path.is_file())
        .ok_or_else(|| io::Error::other("Xvfb missing"))?;
    let dir = tempfile::tempdir()?;
    let helper = dir.path().join("snapshot");
    fs::write(
        &helper,
        include_bytes!(concat!(env!("OUT_DIR"), "/snapshot")),
    )?;
    fs::set_permissions(&helper, fs::Permissions::from_mode(0o500))?;
    let mut stdin = tempfile::tempfile()?;
    stdin.write_all(html.as_bytes())?;
    stdin.rewind()?;
    let mut stdout = tempfile::tempfile()?;
    let mut child = Command::new("/usr/bin/bwrap")
        .env_clear()
        .args([
            "--unshare-all",
            "--unshare-user",
            "--die-with-parent",
            "--new-session",
            "--ro-bind",
            "/usr",
            "/usr",
            "--ro-bind",
            "/etc/fonts",
            "/etc/fonts",
            "--symlink",
            "usr/lib",
            "/lib",
            "--symlink",
            "usr/lib64",
            "/lib64",
            "--symlink",
            "usr/bin",
            "/bin",
            "--proc",
            "/proc",
            "--dev",
            "/dev",
            "--tmpfs",
            "/tmp",
            "--dir",
            "/tmp/.X11-unix",
            "--dir",
            "/sys/block",
            "--dir",
            "/sys/bus",
            "--dir",
            "/sys/class",
            "--dir",
            "/sys/dev",
            "--dir",
            "/sys/devices",
            "--dir",
            "/run",
            "--dir",
            "/home",
            "--setenv",
            "HOME",
            "/home",
            "--setenv",
            "PATH",
            "/usr/bin",
            "--setenv",
            "DISPLAY",
            ":99",
            "--setenv",
            "GDK_BACKEND",
            "x11",
            "--setenv",
            "LANG",
            "C.UTF-8",
            "--setenv",
            "__EGL_VENDOR_LIBRARY_FILENAMES",
            "/usr/share/glvnd/egl_vendor.d/50_mesa.json",
            "--ro-bind",
        ])
        .arg(xvfb)
        .args(["/Xvfb", "--ro-bind"])
        .arg(helper)
        .args([
            "/helper",
            "/helper",
            &width.to_string(),
            &height.to_string(),
        ])
        .stdin(stdin)
        .stdout(stdout.try_clone()?)
        .spawn()?;
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(status)) => return Err(io::Error::other(format!("helper exited {status}"))),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            result => {
                let _ = child.kill();
                child.wait()?;
                return Err(result
                    .err()
                    .unwrap_or_else(|| io::Error::other("snapshot timed out")));
            }
        }
    }
    stdout.rewind()?;
    let mut png = vec![];
    stdout.take(786433).read_to_end(&mut png)?;
    if png.len() > 786432
        || !png.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
        || png.get(16..20) != Some(&width.to_be_bytes())
        || png.get(20..24) != Some(&height.to_be_bytes())
    {
        return Err(io::Error::other("invalid WebKit PNG"));
    }
    Ok(png)
}

#[command]
pub fn static_web_view(input: Snapshot) -> Result<Picture> {
    let html = document(&input)
        .ok_or_else(|| UnikitError::invalid_args("Unsupported static HTML or dimensions"))?;
    let png = render(&html, input.width, input.height)
        .map_err(|error| UnikitError::internal(format!("WebKitGTK sandbox: {error}")))?;
    Ok(Picture {
        uri: format!("data:image/png;base64,{}", STANDARD.encode(png)),
    })
}

pub fn register_commands(builder: PackageBuilder) -> PackageBuilder {
    register!(builder, static_web_view)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(html: &str) -> Snapshot {
        Snapshot {
            html: html.into(),
            width: 160,
            height: 100,
        }
    }

    #[test]
    fn reject_active_or_oversized_input_before_launch() {
        for html in [
            "<script>alert(1)</script>",
            "<img src='file:///etc/passwd'/>",
            "<iframe src='https://example.com'/>",
            "<a href='javascript:alert(1)'>link</a>",
            "<style>@import 'https://example.com';</style>",
            "<body onload='bad()'/>",
            "<meta http-equiv='refresh'/>",
            "<svg/>",
            "<base href='file:///'/>",
            "<div style='background:url(https://example.com)'/>",
            "<div style='color:&#35;fff;behavior:x'/>",
            "<!DOCTYPE html>",
            "<?xml version='1.0'?>",
            "<div xmlns='x'/>",
            "<broken>",
            &"a".repeat(32769),
            &"<b/>".repeat(1024),
            &format!("{}{}", "<b>".repeat(33), "</b>".repeat(33)),
        ] {
            assert!(document(&request(html)).is_none(), "{html}");
        }
        for (width, height) in [(0, 1), (1, 1025), (500, 500), (u32::MAX, u32::MAX)] {
            assert!(
                document(&Snapshot {
                    width,
                    height,
                    ..request("ok")
                })
                .is_none()
            );
        }
        let safe = document(&request("&lt;img src='file:///x'/&gt;")).unwrap();
        assert!(!safe.contains("<img"));
    }

    #[test]
    fn sandboxed_webkit_pixels() {
        let picture = static_web_view(request(
            "<body style='background:#12ab34;color:#fff'><h1>UniKit</h1></body>",
        ))
        .unwrap();
        let bytes = STANDARD
            .decode(picture.uri.strip_prefix("data:image/png;base64,").unwrap())
            .unwrap();
        let mut reader = png::Decoder::new(io::Cursor::new(bytes))
            .read_info()
            .unwrap();
        let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
        let frame = reader.next_frame(&mut pixels).unwrap();
        assert_eq!((frame.width, frame.height), (160, 100));
        let stride = frame.color_type.samples();
        assert!(
            pixels
                .chunks_exact(stride)
                .filter(|p| p[..3] == [18, 171, 52])
                .count()
                > 13000
        );
        assert!(
            pixels
                .chunks_exact(stride)
                .filter(|p| p[..3] == [255, 255, 255])
                .count()
                > 50
        );
    }
}
