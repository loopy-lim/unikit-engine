use unicode_segmentation::UnicodeSegmentation;
use unikit_bridge::prelude::*;

pub use unikit_engine_network::unikit_network_initialize;

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct RuntimeInfoRequest {}

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct RuntimeInfo {
    os: String,
    arch: String,
    version: String,
}

#[command]
pub fn runtime_info(_: RuntimeInfoRequest) -> Result<RuntimeInfo> {
    Ok(RuntimeInfo {
        os: std::env::consts::OS.into(),
        arch: std::env::consts::ARCH.into(),
        version: env!("CARGO_PKG_VERSION").into(),
    })
}

#[unsafe(no_mangle)]
unsafe extern "C" fn unikit_grapheme_bytes(bytes: *const u8, len: usize, backward: bool) -> usize {
    if bytes.is_null() || len == 0 || len > 1_048_576 {
        return 0;
    }
    let Ok(text) = std::str::from_utf8(unsafe { std::slice::from_raw_parts(bytes, len) }) else {
        return 0;
    };
    let mut clusters = text.graphemes(true);
    let cluster = if backward {
        clusters.next_back()
    } else {
        clusters.next()
    };
    cluster.map_or(0, str::len)
}

#[cfg(target_os = "linux")]
mod accessibility;
#[cfg(target_os = "linux")]
mod clipboard;
#[cfg(target_os = "linux")]
mod linking;
#[cfg(target_os = "linux")]
pub mod surface;

#[cfg(target_os = "linux")]
#[unsafe(no_mangle)]
unsafe extern "C" fn unikit_asset_dimensions(
    root: *const std::ffi::c_char,
    uri: *const u8,
    len: usize,
) -> u64 {
    use std::os::unix::ffi::OsStrExt;
    if root.is_null() || uri.is_null() || len > 1024 * 1024 + 22 {
        return 0;
    }
    let root = unsafe { std::ffi::CStr::from_ptr(root) };
    let root = std::path::Path::new(std::ffi::OsStr::from_bytes(root.to_bytes()));
    let Ok(uri) = std::str::from_utf8(unsafe { std::slice::from_raw_parts(uri, len) }) else {
        return 0;
    };
    unikit_assets::raster(root, uri, unikit_assets::MAX_BYTES as usize)
        .filter(unikit_assets::Raster::decodes)
        .map_or(0, |image| {
            u64::from(image.width) << 32 | u64::from(image.height)
        })
}

#[cfg(target_os = "linux")]
#[unsafe(no_mangle)]
unsafe extern "C" fn unikit_register_fonts(
    root: *const std::ffi::c_char,
    alias: extern "C" fn(*const std::ffi::c_char, *const std::ffi::c_char),
) -> bool {
    use std::os::unix::ffi::OsStrExt;
    static FILES: std::sync::OnceLock<Vec<std::fs::File>> = std::sync::OnceLock::new();
    let root = unsafe { std::ffi::CStr::from_ptr(root) };
    let root = std::path::Path::new(std::ffi::OsStr::from_bytes(root.to_bytes()));
    unikit_assets::fonts::register(root, |name, family| alias(name.as_ptr(), family.as_ptr()))
        .is_ok_and(|files| FILES.set(files).is_ok())
}

pub fn engine_package_with(register: fn(PackageBuilder) -> PackageBuilder) -> Package {
    static PACKAGE: std::sync::OnceLock<Package> = std::sync::OnceLock::new();
    PACKAGE
        .get_or_init(|| {
            let builder = register!(Package::builder("dev.unikit.engine"), runtime_info);
            #[cfg(target_os = "linux")]
            let builder = accessibility::register_commands(linking::register_commands(
                clipboard::register_commands(builder),
            ));
            let package = register(builder).build();
            package.register_ffi_with_default(unikit_bridge::ffi::FfiFormat::Json);
            package
        })
        .clone()
}

pub fn engine_package() -> Package {
    engine_package_with(std::convert::identity)
}

#[cfg(not(feature = "external-entry"))]
unikit_bridge::native_entry!(engine_package);
