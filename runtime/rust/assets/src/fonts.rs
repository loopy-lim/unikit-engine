use std::ffi::{CStr, CString, c_char, c_void};
use std::fs::File;
use std::io::{Error, Result};
use std::os::fd::AsRawFd;
use std::path::{Component, Path};

#[link(name = "fontconfig")]
unsafe extern "C" {
    fn FcConfigAppFontAddFile(config: *mut c_void, path: *const c_char) -> i32;
    fn FcFreeTypeQuery(
        path: *const c_char,
        id: u32,
        blanks: *mut c_void,
        count: *mut i32,
    ) -> *mut c_void;
    fn FcPatternGetString(
        pattern: *mut c_void,
        name: *const c_char,
        id: i32,
        value: *mut *const c_char,
    ) -> i32;
    fn FcPatternDestroy(pattern: *mut c_void);
}

pub fn register(root: &Path, mut alias: impl FnMut(&CStr, &CStr)) -> Result<Vec<File>> {
    let Some(index) = super::read_asset(root, "file:///assets/.unikit-fonts", 128 * 1024) else {
        return Ok(Vec::new());
    };
    let invalid = || Error::other("Invalid bundled font");
    let mut files = Vec::new();
    let mut total = 0;
    for name in std::str::from_utf8(&index)
        .map_err(|_| invalid())?
        .split('\0')
    {
        let path = Path::new(name);
        if files.len() >= 128
            || name.len() > 1024
            || !path.components().all(|c| matches!(c, Component::Normal(_)))
            || !matches!(
                path.extension().and_then(|s| s.to_str()),
                Some("ttf" | "otf")
            )
        {
            return Err(invalid());
        }
        let file = super::open(root, name).ok_or_else(invalid)?;
        let info = file.metadata()?;
        if !info.is_file() || info.len() > 16 * 1024 * 1024 {
            return Err(invalid());
        }
        total += info.len();
        if total > 64 * 1024 * 1024 {
            return Err(invalid());
        }
        let stem = CString::new(path.file_stem().ok_or_else(invalid)?.as_encoded_bytes())?;
        let fd = CString::new(format!("/proc/self/fd/{}", file.as_raw_fd()))?;
        unsafe {
            let mut count = 0;
            let pattern = FcFreeTypeQuery(fd.as_ptr(), 0, std::ptr::null_mut(), &mut count);
            if pattern.is_null() {
                return Err(invalid());
            }
            let mut family = std::ptr::null();
            let ok = FcPatternGetString(pattern, c"family".as_ptr(), 0, &mut family) == 0
                && FcConfigAppFontAddFile(std::ptr::null_mut(), fd.as_ptr()) != 0;
            if ok {
                alias(&stem, CStr::from_ptr(family));
            }
            FcPatternDestroy(pattern);
            if !ok {
                return Err(invalid());
            }
        }
        files.push(file);
    }
    Ok(files)
}
