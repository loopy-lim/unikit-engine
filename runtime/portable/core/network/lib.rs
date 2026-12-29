mod network {
    include!("../../../src/network.rs");
    #[cfg(feature = "desktop-services")]
    include!("services.rs");
}

#[cfg(feature = "desktop-services")]
pub use network::{ClientSession, Command, Update};

#[unsafe(no_mangle)]
pub extern "C" fn unikit_network_initialize() {
    network::initialize();
}
