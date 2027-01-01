use std::{env, path::PathBuf};
fn main() {
    println!("cargo:rustc-check-cfg=cfg(feature, values(\"desktop-services\", \"cookies\"))");
    let d = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.build");
    if env::var_os("CARGO_FEATURE_RUNTIME").is_some() {
        let dir = d.join("runtime");
        println!(
            "cargo:rerun-if-changed={}/libfabric_bridge.a",
            dir.display()
        );
        println!("cargo:rerun-if-changed={}/flags", dir.display());
        println!(
            "cargo:rustc-link-arg-bin=rn-host={}/libfabric_bridge.a",
            dir.display()
        );
        for flag in std::fs::read_to_string(dir.join("flags"))
            .expect("run bun run runtime:build first")
            .lines()
        {
            println!("cargo:rustc-link-arg-bin=rn-host={flag}");
        }
        println!("cargo:rustc-link-arg-bin=rn-host=-latomic");
        return;
    }
    println!("cargo:rerun-if-changed={}/libfabric_bridge.a", d.display());
    println!("cargo:rustc-link-search=native={}", d.display());
    println!("cargo:rustc-link-lib=static=fabric_bridge");
    for name in ["double-conversion", "fmt", "atomic", "stdc++"] {
        println!("cargo:rustc-link-lib={name}");
    }
}
