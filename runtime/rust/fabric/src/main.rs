#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
use linux::{Event, LIMIT, Result, dispatch};

#[cfg(target_os = "linux")]
fn main() -> Result<()> {
    linux::start()
}

#[cfg(not(target_os = "linux"))]
fn main() -> Result<(), &'static str> {
    Err("unikit-fabric requires Linux; use the platform React Native host")
}
