use arboard::{Clipboard, Error};
use std::cell::RefCell;
use std::ffi::c_void;
use unikit_bridge::prelude::*;

const LIMIT: usize = 1_048_576;

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct ClipboardReadRequest {}

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct ClipboardText {
    text: String,
}

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct ClipboardWriteResult {}

pub fn register_commands(builder: PackageBuilder) -> PackageBuilder {
    register!(builder, clipboard_read, clipboard_write)
}

thread_local! {
    static SYSTEM: RefCell<Option<Clipboard>> = const { RefCell::new(None) };
}

fn with_clipboard<T>(
    action: impl FnOnce(&mut Clipboard) -> std::result::Result<T, Error>,
) -> Option<T> {
    SYSTEM.with_borrow_mut(|slot| {
        if slot.is_none() {
            *slot = Clipboard::new().ok();
        }
        action(slot.as_mut()?).ok()
    })
}

#[command]
pub fn clipboard_read(_: ClipboardReadRequest) -> Result<ClipboardText> {
    let text = with_clipboard(|clipboard| match clipboard.get_text() {
        Err(Error::ContentNotAvailable) => Ok(String::new()),
        result => result,
    })
    .ok_or_else(|| UnikitError::internal("Clipboard read failed"))?;
    if text.len() > LIMIT {
        return Err(UnikitError::invalid_args("Clipboard text exceeds 1 MiB"));
    }
    Ok(ClipboardText { text })
}

#[command]
pub fn clipboard_write(input: ClipboardText) -> Result<ClipboardWriteResult> {
    if input.text.len() > LIMIT {
        return Err(UnikitError::invalid_args("Clipboard text exceeds 1 MiB"));
    }
    with_clipboard(|clipboard| clipboard.set_text(input.text))
        .ok_or_else(|| UnikitError::internal("Clipboard write failed"))?;
    Ok(ClipboardWriteResult {})
}

#[unsafe(no_mangle)]
unsafe extern "C" fn unikit_clipboard_write(bytes: *const u8, len: usize) -> bool {
    if bytes.is_null() || len > LIMIT {
        return false;
    }
    let Ok(text) = std::str::from_utf8(unsafe { std::slice::from_raw_parts(bytes, len) }) else {
        return false;
    };
    clipboard_write(ClipboardText {
        text: text.to_owned(),
    })
    .is_ok()
}

#[unsafe(no_mangle)]
extern "C" fn unikit_clipboard_read(
    context: *mut c_void,
    receive: extern "C" fn(*mut c_void, *const u8, usize),
) -> bool {
    let Ok(ClipboardText { text }) = clipboard_read(ClipboardReadRequest {}) else {
        return false;
    };
    receive(context, text.as_ptr(), text.len());
    true
}
