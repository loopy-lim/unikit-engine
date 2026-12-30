use std::{env, path::PathBuf, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=helper.c");
    let flags = Command::new("pkg-config")
        .args(["--cflags", "--libs", "webkit2gtk-4.1"])
        .output()
        .expect("pkg-config required");
    assert!(
        flags.status.success(),
        "WebKitGTK 4.1 development files required"
    );
    let helper = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("snapshot");
    let status = Command::new("cc")
        .args(["-O2", "helper.c", "-o"])
        .arg(helper)
        .args(String::from_utf8(flags.stdout).unwrap().split_whitespace())
        .status()
        .expect("C compiler required");
    assert!(status.success(), "WebKitGTK snapshot helper build failed");
}
