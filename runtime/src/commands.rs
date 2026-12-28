use std::sync::OnceLock;
use unikit_bridge::Package;

static PACKAGE: OnceLock<Package> = OnceLock::new();

pub fn initialize() {
    PACKAGE.get_or_init(|| {
        Package::builder("dev.unikit.fabric")
            .command("addSeven", |n: i32| Ok(n.saturating_add(7)))
            .build()
    });
}

#[unsafe(no_mangle)]
unsafe extern "C" fn fb_host_add(input: i32, result: *mut i32) -> i32 {
    if result.is_null() || !result.is_aligned() {
        return 1;
    }
    let Ok(Some(value)) =
        std::panic::catch_unwind(|| PACKAGE.get()?.invoke::<_, i32>("addSeven", input).ok())
    else {
        return 3;
    };
    unsafe { result.write(value) };
    0
}
