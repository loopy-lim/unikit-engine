use std::path::Path;
use std::process::{Command, Stdio};
use unikit_bridge::prelude::*;

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct UrlRequest {
    url: String,
}

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct CanOpenResult {
    ok: bool,
}

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct EmptyRequest {}

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct EmptyResult {}

fn valid_https_url(raw: &str) -> Option<&str> {
    if raw.len() > 4096 || raw.len() < 9 {
        return None;
    }
    let head = raw.as_bytes().get(..8)?;
    if !head.eq_ignore_ascii_case(b"https://") {
        return None;
    }
    if raw
        .bytes()
        .any(|b| b <= 0x20 || b == 0x7f || b == b'\\')
    {
        return None;
    }
    let rest = &raw[8..];
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let lower = raw.to_ascii_lowercase();
    if lower.contains("%0a") || lower.contains("%0d") {
        return None;
    }
    Some(raw)
}

pub fn register_commands(builder: PackageBuilder) -> PackageBuilder {
    register!(builder, linking_can_open_url, linking_open_url, linking_open_settings)
}

#[command]
pub fn linking_can_open_url(input: UrlRequest) -> Result<CanOpenResult> {
    if valid_https_url(&input.url).is_none() || !Path::new("/usr/bin/xdg-open").exists() {
        return Ok(CanOpenResult { ok: false });
    }
    let ok = Command::new("/usr/bin/xdg-mime")
        .args(["query", "default", "x-scheme-handler/https"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .is_ok_and(|out| {
            out.status.success()
                && String::from_utf8_lossy(&out.stdout)
                    .trim()
                    .ends_with(".desktop")
        });
    Ok(CanOpenResult { ok })
}

#[command]
pub fn linking_open_url(input: UrlRequest) -> Result<EmptyResult> {
    let url = valid_https_url(&input.url)
        .ok_or_else(|| UnikitError::invalid_args("Only HTTPS links without credentials are supported"))?;
    let mut child = Command::new("/usr/bin/xdg-open")
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| UnikitError::internal("Unable to open HTTPS link"))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(EmptyResult {})
}

#[command]
pub fn linking_open_settings(_: EmptyRequest) -> Result<EmptyResult> {
    let tool = [
        "/usr/bin/gnome-control-center",
        "/usr/bin/systemsettings",
        "/usr/bin/systemsettings5",
        "/usr/bin/xfce4-settings-manager",
        "/usr/bin/cinnamon-settings",
        "/usr/bin/mate-control-center",
    ]
    .into_iter()
    .find(|path| Path::new(path).exists())
    .ok_or_else(|| UnikitError::internal("Desktop settings application unavailable"))?;
    let mut child = Command::new(tool)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| UnikitError::internal("Unable to open desktop settings"))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(EmptyResult {})
}

#[cfg(test)]
mod tests {
    use super::valid_https_url;

    #[test]
    fn valid_https_url_handles_non_ascii_and_rejects_unsafe_urls() {
        assert_eq!(valid_https_url("https://example.com/a"), Some("https://example.com/a"));
        assert_eq!(valid_https_url("HTTPS://example.com"), Some("HTTPS://example.com"));
        assert_eq!(valid_https_url("€€€€"), None);
        assert_eq!(valid_https_url("http://é"), None);
        assert_eq!(valid_https_url("한글한글한글"), None);
        assert_eq!(valid_https_url("http://example.com"), None);
        assert_eq!(valid_https_url("https://user@example.com"), None);
        assert_eq!(valid_https_url("https://example.com/%0a"), None);
        assert_eq!(valid_https_url("https://example.com/a b"), None);
    }
}
