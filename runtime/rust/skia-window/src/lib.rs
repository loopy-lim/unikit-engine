#[cfg(target_os = "linux")]
mod access;
#[cfg(target_os = "linux")]
mod images;
#[cfg(target_os = "linux")]
mod window;

use std::ffi::{c_char, c_int};

#[cfg(target_os = "linux")]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn unikit_skia_window_run(
    app: *const c_char,
    bundle_dir: *const c_char,
    storage_path: *const c_char,
) -> c_int {
    unsafe { window::run(app, bundle_dir, storage_path) }
}

#[cfg(not(target_os = "linux"))]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn unikit_skia_window_run(
    _: *const c_char,
    _: *const c_char,
    _: *const c_char,
) -> c_int {
    eprintln!("unikit-skia-window requires Linux; use the platform React Native host");
    1
}
