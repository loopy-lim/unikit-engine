//! JNI surface over `unikit_mobile::Mobile` for the Android Java host.
//!
//! Every handle belongs to one Java thread; nothing here is shared across threads.
//! Errors are reported as `java.lang/RuntimeException` messages so the Java side
//! can surface them through logcat instead of aborting the process.

use jni::JNIEnv;
use jni::objects::{JClass, JIntArray, JString};
use jni::sys::{jint, jlong, jstring};
use std::panic::{AssertUnwindSafe, catch_unwind};
#[cfg(any(not(feature = "renderer"), feature = "clay"))]
use std::path::PathBuf;
#[cfg(feature = "renderer")]
use unikit_clay_mobile::Mobile;
#[cfg(not(feature = "renderer"))]
use unikit_mobile::Mobile;

const MAX_SIDE: u32 = 16384;
const MAX_PIXELS: u64 = 16_777_216;

type Outcome<T> = Result<T, String>;

fn dimensions(width: jint, height: jint) -> Outcome<(u32, u32)> {
    let (Ok(width), Ok(height)) = (u32::try_from(width), u32::try_from(height)) else {
        return Err("Invalid mobile dimensions".into());
    };
    if width == 0 || height == 0 || width > MAX_SIDE || height > MAX_SIDE {
        return Err(format!("Invalid mobile dimensions {width}x{height}"));
    }
    if u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err(format!(
            "Mobile dimensions {width}x{height} exceed pixel budget"
        ));
    }
    Ok((width, height))
}

unsafe fn mobile(handle: jlong) -> Outcome<&'static mut Mobile> {
    if handle == 0 {
        return Err("Mobile handle is closed".into());
    }
    // SAFETY: the handle comes from `Box::into_raw` in `create` and is destroyed exactly once.
    Ok(unsafe { &mut *(handle as *mut Mobile) })
}

fn guard<T>(env: &mut JNIEnv, fallback: T, body: impl FnOnce(&mut JNIEnv) -> Outcome<T>) -> T {
    match catch_unwind(AssertUnwindSafe(|| body(env))) {
        Ok(Ok(value)) => value,
        Ok(Err(message)) => throw(env, &message, fallback),
        Err(panic) => throw(env, &panic_message(panic), fallback),
    }
}

fn panic_message(panic: Box<dyn std::any::Any + Send>) -> String {
    let text = panic
        .downcast_ref::<&str>()
        .map(|s| (*s).to_string())
        .or_else(|| panic.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "unknown panic".into());
    format!("Rust panic: {text}")
}

fn throw<T>(env: &mut JNIEnv, message: &str, fallback: T) -> T {
    // A Java exception raised by a failed JNI call is already propagating.
    if matches!(env.exception_check(), Ok(true)) {
        return fallback;
    }
    let _ = env.throw_new("java/lang/RuntimeException", message);
    fallback
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_unikit_host_UnikitNative_create(
    mut env: JNIEnv,
    _class: JClass,
    width: jint,
    height: jint,
    _assets: JString,
    _storage: JString,
    _library: JString,
    _icu: JString,
) -> jlong {
    guard(&mut env, 0, |env| {
        let (width, height) = dimensions(width, height)?;
        #[cfg(any(not(feature = "renderer"), feature = "clay"))]
        let (assets, storage) = {
            let assets = String::from(env.get_string(&_assets).map_err(|e| e.to_string())?);
            let storage = String::from(env.get_string(&_storage).map_err(|e| e.to_string())?);
            (
                (!assets.is_empty()).then(|| PathBuf::from(assets)),
                PathBuf::from(storage),
            )
        };
        #[cfg(feature = "renderer")]
        let mobile = {
            let library = String::from(env.get_string(&_library).map_err(|e| e.to_string())?);
            let icu = String::from(env.get_string(&_icu).map_err(|e| e.to_string())?);
            Mobile::open(
                width,
                height,
                #[cfg(feature = "clay")]
                assets,
                #[cfg(feature = "clay")]
                storage,
                std::path::Path::new(&library),
                &icu,
            )
            .map_err(|e| e.to_string())?
        };
        #[cfg(not(feature = "renderer"))]
        let mobile = Mobile::new(width, height, assets).with_storage(storage);
        Ok(Box::into_raw(Box::new(mobile)) as jlong)
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_unikit_host_UnikitNative_destroy(
    mut env: JNIEnv,
    _class: JClass,
    handle: jlong,
) {
    guard(&mut env, (), |_| {
        let pointer = handle as *mut Mobile;
        if !pointer.is_null() {
            drop(unsafe { Box::from_raw(pointer) });
        }
        Ok(())
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_unikit_host_UnikitNative_resize(
    mut env: JNIEnv,
    _class: JClass,
    handle: jlong,
    width: jint,
    height: jint,
) {
    guard(&mut env, (), |_| {
        let (width, height) = dimensions(width, height)?;
        unsafe { mobile(handle)? }.resize(width, height);
        Ok(())
    })
}

/// Returns the response or event JSON, or null when the message produced nothing.
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_unikit_host_UnikitNative_handle(
    mut env: JNIEnv,
    _class: JClass,
    handle: jlong,
    json: JString,
) -> jstring {
    let result = guard(&mut env, None, |env| {
        let message = String::from(env.get_string(&json).map_err(|e| e.to_string())?);
        let response = unsafe { mobile(handle)? }.handle(&message)?;
        if response.is_empty() {
            return Ok(None);
        }
        let response = env.new_string(&response).map_err(|e| e.to_string())?;
        Ok(Some(response.into_raw()))
    });
    result.unwrap_or(std::ptr::null_mut())
}

/// Copies the current opaque 0xAARRGGBB frame into `out`; returns the number of pixels copied.
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_unikit_host_UnikitNative_pixels(
    mut env: JNIEnv,
    _class: JClass,
    handle: jlong,
    out: JIntArray,
) -> jint {
    guard(&mut env, 0, |env| {
        let frame = unsafe { mobile(handle)? };
        let pixels = frame.pixels();
        let capacity = env
            .get_array_length(&out)
            .map_err(|e| e.to_string())?
            .max(0) as usize;
        let count = pixels.len().min(capacity);
        // u32 and jint share layout; Android ARGB_8888 ints are exactly 0xAARRGGBB.
        let words = unsafe { std::slice::from_raw_parts(pixels.as_ptr() as *const jint, count) };
        env.set_int_array_region(&out, 0, words)
            .map_err(|e| e.to_string())?;
        Ok(count as jint)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dimensions_follow_the_renderer_budget() {
        assert_eq!(dimensions(411, 914), Ok((411, 914)));
        assert!(dimensions(0, 914).is_err());
        assert!(dimensions(-1, 10).is_err());
        assert!(dimensions(16385, 1).is_err());
        assert!(dimensions(4096, 4096).is_ok());
        assert!(dimensions(8192, 4096).is_err());
    }

    #[test]
    fn panic_messages_carry_the_payload() {
        let text = catch_unwind(|| panic!("boom {}", 7)).unwrap_err();
        assert_eq!(panic_message(text), "Rust panic: boom 7");
    }
}
