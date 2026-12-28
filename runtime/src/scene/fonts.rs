use super::{FontMgr, TypefaceFontProvider, borrowed};
use skia_safe::Typeface;
use std::{collections::BTreeMap, io::Read, path::PathBuf, sync::OnceLock};

struct Family {
    name: String,
    alias: String,
    faces: Vec<Typeface>,
}

fn load() -> Option<Vec<Family>> {
    let bundle = PathBuf::from(std::env::var_os("FB_BUNDLE_PATH")?)
        .canonicalize()
        .ok()?;
    let root = bundle.parent()?.join("assets");
    if !root.symlink_metadata().ok()?.is_dir() {
        return None;
    }
    let mut pending = vec![root];
    let mut files = Vec::new();
    while let Some(dir) = pending.pop() {
        for entry in std::fs::read_dir(dir).ok()? {
            let entry = entry.ok()?;
            let kind = entry.file_type().ok()?;
            let path = entry.path();
            if kind.is_dir() {
                pending.push(path);
            } else if kind.is_file()
                && matches!(
                    path.extension().and_then(|s| s.to_str()),
                    Some("ttf" | "otf")
                )
            {
                if files.len() >= 128 {
                    return None;
                }
                files.push(path);
            }
        }
    }
    files.sort();
    let mgr = FontMgr::custom_empty()?;
    let mut families = BTreeMap::<String, Vec<Typeface>>::new();
    let mut remaining: u64 = 64 * 1024 * 1024;
    for path in files {
        let mut bytes = Vec::new();
        let limit = remaining.min(16 * 1024 * 1024);
        std::fs::File::open(&path)
            .ok()?
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .ok()?;
        if bytes.len() as u64 > limit {
            return None;
        }
        remaining -= bytes.len() as u64;
        let Some(face) = mgr.new_from_bytes(&bytes, None) else {
            crate::diagnostics::line(format_args!("Invalid app font; using fallback"));
            continue;
        };
        let names = [
            Some(face.family_name()),
            face.post_script_name(),
            path.file_stem().and_then(|s| s.to_str()).map(str::to_owned),
        ];
        for name in names
            .into_iter()
            .flatten()
            .collect::<std::collections::BTreeSet<_>>()
        {
            families.entry(name).or_default().push(face.clone());
        }
    }
    Some(
        families
            .into_iter()
            .enumerate()
            .map(|(i, (name, faces))| Family {
                name,
                faces,
                alias: format!("AppFont{i}"),
            })
            .collect(),
    )
}

fn families() -> &'static [Family] {
    static FAMILIES: OnceLock<Vec<Family>> = OnceLock::new();
    FAMILIES.get_or_init(|| load().unwrap_or_default())
}

pub(super) fn register(provider: &mut TypefaceFontProvider) {
    for family in families() {
        for face in &family.faces {
            provider.register_typeface(face.clone(), family.alias.as_str());
        }
    }
}

pub(super) fn alias(id: u32) -> Option<&'static str> {
    families()
        .get(id.checked_sub(1)? as usize)
        .map(|f| f.alias.as_str())
}

#[unsafe(no_mangle)]
unsafe extern "C" fn fb_font_id(bytes: *const u8, len: u32) -> u32 {
    std::panic::catch_unwind(|| {
        let name = std::str::from_utf8(unsafe { borrowed(bytes, len) }?).ok()?;
        families()
            .binary_search_by_key(&name, |family| family.name.as_str())
            .ok()
            .map(|i| i as u32 + 1)
    })
    .ok()
    .flatten()
    .unwrap_or(0)
}
