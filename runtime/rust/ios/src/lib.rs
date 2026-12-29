use std::ffi::{CStr, CString, c_char};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::PathBuf;
use std::ptr;
#[cfg(feature = "renderer")]
use unikit_clay_mobile::Mobile;
#[cfg(not(feature = "renderer"))]
use unikit_mobile::Mobile;

pub struct UnikitMobile(Mobile);

#[repr(C)]
pub struct UnikitPixelBuffer {
    pub ptr: *const u32,
    pub len: usize,
}

fn to_c_string(text: String) -> *mut c_char {
    match CString::new(text) {
        Ok(c) => c.into_raw(),
        Err(err) => {
            let mut bytes = err.into_vec();
            for b in &mut bytes {
                if *b == 0 {
                    *b = b' ';
                }
            }
            CString::new(bytes)
                .map(CString::into_raw)
                .unwrap_or(ptr::null_mut())
        }
    }
}

unsafe fn write_out(slot: *mut *mut c_char, text: String) {
    if !slot.is_null() {
        unsafe { *slot = to_c_string(text) };
    }
}

/// # Safety
/// Non-null paths must be readable NUL-terminated strings. Use and free the returned handle on this thread only.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn unikit_mobile_new(
    width: u32,
    height: u32,
    _assets_path: *const c_char,
    _bundle_path: *const c_char,
) -> *mut UnikitMobile {
    let result = catch_unwind(|| {
        #[cfg(any(not(feature = "renderer"), feature = "clay"))]
        let assets = if _assets_path.is_null() {
            None
        } else {
            let s = unsafe { CStr::from_ptr(_assets_path) }
                .to_str()
                .ok()
                .filter(|p| !p.is_empty());
            s.map(PathBuf::from)
        };
        #[cfg(feature = "renderer")]
        let mobile = {
            if _bundle_path.is_null() {
                return ptr::null_mut();
            }
            let bundle = PathBuf::from(
                unsafe { CStr::from_ptr(_bundle_path) }
                    .to_string_lossy()
                    .as_ref(),
            );
            #[cfg(feature = "clay")]
            let Some(home) = std::env::var_os("HOME") else {
                return ptr::null_mut();
            };
            match Mobile::open(
                width,
                height,
                #[cfg(feature = "clay")]
                assets,
                #[cfg(feature = "clay")]
                PathBuf::from(home).join("Library"),
                &bundle.join("Frameworks/libLynxClayWindowless.dylib"),
                &bundle.join("clay/icudtl.dat").to_string_lossy(),
            ) {
                Ok(mobile) => mobile,
                Err(error) => {
                    eprintln!("Clay initialization failed: {error}");
                    return ptr::null_mut();
                }
            }
        };
        #[cfg(not(feature = "renderer"))]
        let mobile = Mobile::new(width, height, assets);
        #[cfg(all(target_os = "ios", not(feature = "renderer")))]
        let mobile = match std::env::var_os("HOME") {
            Some(home) => mobile.with_storage(PathBuf::from(home).join("Library")),
            None => mobile,
        };
        Box::into_raw(Box::new(UnikitMobile(mobile)))
    });
    result.unwrap_or(ptr::null_mut())
}

/// # Safety
/// A non-null handle must be a live, exclusively owned result of `unikit_mobile_new` on this thread.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn unikit_mobile_free(mobile: *mut UnikitMobile) {
    if mobile.is_null() {
        return;
    }
    let _ = catch_unwind(AssertUnwindSafe(|| {
        drop(unsafe { Box::from_raw(mobile) });
    }));
}

/// # Safety
/// The handle must be null or exclusively accessible on its creating thread. Discard previous pixel borrows first.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn unikit_mobile_resize(mobile: *mut UnikitMobile, width: u32, height: u32) {
    if mobile.is_null() {
        return;
    }
    let _ = catch_unwind(AssertUnwindSafe(|| {
        let instance = unsafe { &mut *mobile };
        instance.0.resize(width, height);
    }));
}

/// # Safety
/// Use a live exclusive handle on its creating thread and a readable NUL-terminated message.
/// Non-null output slots must be distinct and writable. Release returned strings with `unikit_string_free`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn unikit_mobile_handle(
    mobile: *mut UnikitMobile,
    json: *const c_char,
    out_event_json: *mut *mut c_char,
    out_error: *mut *mut c_char,
) -> bool {
    if !out_event_json.is_null() {
        unsafe { *out_event_json = ptr::null_mut() };
    }
    if !out_error.is_null() {
        unsafe { *out_error = ptr::null_mut() };
    }
    if mobile.is_null() || json.is_null() {
        unsafe { write_out(out_error, "Null argument to unikit_mobile_handle".into()) };
        return false;
    }
    let result = catch_unwind(AssertUnwindSafe(|| {
        let instance = unsafe { &mut *mobile };
        let input = match unsafe { CStr::from_ptr(json) }.to_str() {
            Ok(s) => s,
            Err(err) => {
                unsafe { write_out(out_error, format!("Invalid UTF-8 JSON: {err}")) };
                return false;
            }
        };
        match instance.0.handle(input) {
            Ok(response) => {
                if !response.is_empty() {
                    unsafe { write_out(out_event_json, response) };
                }
                true
            }
            Err(err) => {
                unsafe { write_out(out_error, err) };
                false
            }
        }
    }));
    match result {
        Ok(ok) => ok,
        Err(_) => {
            unsafe { write_out(out_error, "Rust panic inside unikit_mobile_handle".into()) };
            false
        }
    }
}

/// # Safety
/// Read a live handle on its creating thread. The returned pixels are borrowed until the next mutation or free.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn unikit_mobile_pixels(mobile: *const UnikitMobile) -> UnikitPixelBuffer {
    if mobile.is_null() {
        return UnikitPixelBuffer {
            ptr: ptr::null(),
            len: 0,
        };
    }
    let result = catch_unwind(AssertUnwindSafe(|| {
        let instance = unsafe { &*mobile };
        let pixels = instance.0.pixels();
        if pixels.is_empty() {
            UnikitPixelBuffer {
                ptr: ptr::null(),
                len: 0,
            }
        } else {
            UnikitPixelBuffer {
                ptr: pixels.as_ptr(),
                len: pixels.len(),
            }
        }
    }));
    result.unwrap_or(UnikitPixelBuffer {
        ptr: ptr::null(),
        len: 0,
    })
}

/// # Safety
/// Pass null or an unmodified string returned by `unikit_mobile_handle` exactly once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn unikit_string_free(ptr: *mut c_char) {
    if ptr.is_null() {
        return;
    }
    let _ = catch_unwind(AssertUnwindSafe(|| {
        drop(unsafe { CString::from_raw(ptr) });
    }));
}
