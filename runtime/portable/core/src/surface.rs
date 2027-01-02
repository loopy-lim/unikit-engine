use std::ffi::c_char;
use std::sync::RwLock;

type PublishSink =
    unsafe extern "C" fn(*const c_char, u32, u32, *const u8, usize) -> bool;
type RemoveSink = unsafe extern "C" fn(*const c_char);

#[derive(Clone, Copy)]
struct SurfaceSinks {
    publish: PublishSink,
    remove: RemoveSink,
}

static SINKS: RwLock<Option<SurfaceSinks>> = RwLock::new(None);

#[unsafe(no_mangle)]
pub unsafe extern "C" fn unikit_surface_set_sink(
    publish: Option<PublishSink>,
    remove: Option<RemoveSink>,
) {
    if let Ok(mut guard) = SINKS.write() {
        *guard = match (publish, remove) {
            (Some(publish), Some(remove)) => Some(SurfaceSinks { publish, remove }),
            _ => None,
        };
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn unikit_surface_publish_rgba(
    name: *const c_char,
    width: u32,
    height: u32,
    rgba: *const u8,
    len: usize,
) -> bool {
    let sink = SINKS.read().ok().and_then(|guard| *guard);
    match sink {
        Some(sinks) => unsafe { (sinks.publish)(name, width, height, rgba, len) },
        None => false,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn unikit_surface_remove(name: *const c_char) {
    let sink = SINKS.read().ok().and_then(|guard| *guard);
    if let Some(sinks) = sink {
        unsafe { (sinks.remove)(name) };
    }
}
