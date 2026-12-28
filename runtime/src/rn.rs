use std::process::ExitCode;
mod commands;
mod diagnostics;
mod linking;
mod network;
fn main() -> ExitCode {
    if let Some(status) = linking::initialize() {
        return status;
    }
    network::initialize();
    commands::initialize();
    let status = unikit_fabric_desktop::scene::run_rn();
    diagnostics::line(format_args!("RN host status={status}"));
    ExitCode::from(u8::try_from(status).unwrap_or(1))
}
