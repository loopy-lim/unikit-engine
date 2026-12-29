#[path = "../../scroll_smoke.rs"]
mod scroll_smoke;

use std::ffi::{CStr, c_char};

#[unsafe(no_mangle)]
extern "C" fn retained_scroll_smoke() -> bool {
    scroll_smoke::verify().is_ok()
}

#[unsafe(no_mangle)]
unsafe extern "C" fn render_smoke(
    json: *const c_char,
    width: u32,
    height: u32,
    pixels: *mut u32,
    hit: *mut i32,
) -> bool {
    let bytes = unsafe { CStr::from_ptr(json) }.to_bytes();
    let result = serde_json::from_slice(bytes)
        .map_err(|e| e.to_string())
        .and_then(|tree| unikit_renderer::render(&tree, width, height));
    match result {
        Ok(frame) if frame.pixels.len() == width as usize * height as usize => {
            unsafe {
                pixels.copy_from_nonoverlapping(frame.pixels.as_ptr(), frame.pixels.len());
                *hit = frame.hit(16., 16.).unwrap_or(0);
            }
            true
        }
        Ok(_) => false,
        Err(error) => {
            eprintln!("{error}");
            false
        }
    }
}
