use std::path::Path;
use std::process::{Command, Stdio};
use unikit_bridge::prelude::*;

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct AccessibilityRequest {}

#[derive(Serialize, Deserialize, JsonSchema, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AccessibilityState {
    pub screen_reader: bool,
    pub reduce_motion: bool,
    pub high_contrast: bool,
}

fn parse_gsettings_bool(stdout: &str) -> Option<bool> {
    match stdout.trim() {
        "true" => Some(true),
        "false" => Some(false),
        _ => None,
    }
}

fn query_gsettings_bool(schema: &str, key: &str) -> Option<bool> {
    if !Path::new("/usr/bin/gsettings").exists() {
        return None;
    }
    let output = Command::new("/usr/bin/gsettings")
        .args(["get", schema, key])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    parse_gsettings_bool(&String::from_utf8_lossy(&output.stdout))
}

fn detect_screen_reader(gsettings_enabled: Option<bool>, no_at_bridge: Option<&str>) -> bool {
    if no_at_bridge == Some("1") {
        return false;
    }
    gsettings_enabled.unwrap_or(false)
}

fn detect_reduce_motion(enable_animations: Option<bool>) -> bool {
    enable_animations == Some(false)
}

fn detect_high_contrast(gsettings_enabled: Option<bool>, gtk_theme: Option<&str>) -> bool {
    if gsettings_enabled == Some(true) {
        return true;
    }
    gtk_theme.is_some_and(|theme| theme.to_ascii_lowercase().contains("highcontrast"))
}

pub fn register_commands(builder: PackageBuilder) -> PackageBuilder {
    register!(builder, accessibility_state)
}

#[command]
pub fn accessibility_state(_: AccessibilityRequest) -> Result<AccessibilityState> {
    let no_at_bridge = std::env::var("NO_AT_BRIDGE").ok();
    let gtk_theme = std::env::var("GTK_THEME").ok();
    let sr = query_gsettings_bool("org.gnome.desktop.a11y.applications", "screen-reader-enabled");
    let anim = query_gsettings_bool("org.gnome.desktop.interface", "enable-animations");
    let hc = query_gsettings_bool("org.gnome.desktop.a11y.interface", "high-contrast");
    Ok(AccessibilityState {
        screen_reader: detect_screen_reader(sr, no_at_bridge.as_deref()),
        reduce_motion: detect_reduce_motion(anim),
        high_contrast: detect_high_contrast(hc, gtk_theme.as_deref()),
    })
}

#[cfg(test)]
mod tests {
    use super::{
        detect_high_contrast, detect_reduce_motion, detect_screen_reader, parse_gsettings_bool,
    };

    #[test]
    fn parses_gsettings_booleans() {
        assert_eq!(parse_gsettings_bool("true\n"), Some(true));
        assert_eq!(parse_gsettings_bool(" false \r\n"), Some(false));
        assert_eq!(parse_gsettings_bool(""), None);
        assert_eq!(parse_gsettings_bool("unknown"), None);
    }

    #[test]
    fn resolves_accessibility_flags_from_os_signals() {
        assert!(detect_screen_reader(Some(true), None));
        assert!(!detect_screen_reader(Some(true), Some("1")));
        assert!(!detect_screen_reader(None, None));
        assert!(detect_reduce_motion(Some(false)));
        assert!(!detect_reduce_motion(Some(true)));
        assert!(!detect_reduce_motion(None));
        assert!(detect_high_contrast(Some(true), None));
        assert!(detect_high_contrast(Some(false), Some("HighContrastInverse")));
        assert!(!detect_high_contrast(Some(false), Some("Adwaita-dark")));
    }
}
