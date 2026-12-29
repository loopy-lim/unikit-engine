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

pub fn engine_package() -> Package {
    static PACKAGE: std::sync::OnceLock<Package> = std::sync::OnceLock::new();
    PACKAGE
        .get_or_init(|| {
            let package = register!(Package::builder("dev.unikit.engine"), runtime_info).build();
            package.register_ffi_with_default(unikit_bridge::ffi::FfiFormat::Json);
            package
        })
        .clone()
}

unikit_bridge::native_entry!(engine_package);
