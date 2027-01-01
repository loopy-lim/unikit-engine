mod network {
    include!("../../../src/network.rs");
    #[cfg(feature = "desktop-services")]
    include!("services.rs");
}

#[cfg(all(feature = "desktop-services", target_os = "linux"))]
pub use network::{ImageRequest, ImageTask};
#[cfg(feature = "desktop-services")]
pub use network::{ClientSession, Command, Update};

#[unsafe(no_mangle)]
pub extern "C" fn unikit_network_initialize() {
    network::initialize();
}
