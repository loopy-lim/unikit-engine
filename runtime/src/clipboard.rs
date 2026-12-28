mod reader;
use arboard::Clipboard;
use std::{cell::RefCell, panic::catch_unwind};

const MAX_BYTES: usize = 1024 * 1024;

thread_local! {
    static CLIPBOARD: RefCell<Option<Clipboard>> = const { RefCell::new(None) };
}

fn access(op: impl FnOnce(&mut Clipboard) -> Option<i32> + std::panic::UnwindSafe) -> i32 {
    catch_unwind(|| {
        CLIPBOARD.with_borrow_mut(|slot| {
            if slot.is_none() {
                *slot = Clipboard::new().ok();
            }
            op(slot.as_mut()?)
        })
    })
    .ok()
    .flatten()
    .unwrap_or(-1)
}

pub(crate) fn read() -> Option<String> {
    catch_unwind(reader::read)
        .ok()
        .flatten()
        .filter(|s| s.len() <= MAX_BYTES)
}

#[unsafe(no_mangle)]
unsafe extern "C" fn fb_clipboard_read(out: *mut u8, capacity: u32) -> i32 {
    let Some(text) = read().filter(|s| !out.is_null() && s.len() <= capacity as usize) else {
        return -1;
    };
    unsafe { std::ptr::copy_nonoverlapping(text.as_ptr(), out, text.len()) };
    text.len() as i32
}

#[unsafe(no_mangle)]
unsafe extern "C" fn fb_clipboard_write(bytes: *const u8, len: u32) -> i32 {
    if bytes.is_null() || len as usize > MAX_BYTES {
        return -1;
    }
    access(|clipboard| {
        let text =
            std::str::from_utf8(unsafe { std::slice::from_raw_parts(bytes, len as usize) }).ok()?;
        if text.contains('\0') {
            return None;
        }
        clipboard.set_text(text).ok()?;
        Some(0)
    })
}
