use std::{env, ffi::OsStr, path::Path, process::Command};

pub fn build(media_dir: impl AsRef<Path>) {
    let target = env::var("TARGET").expect("Cargo TARGET");
    assert_eq!(
        target,
        env::var("HOST").expect("Cargo HOST"),
        "peer media requires a native build"
    );
    assert_eq!(env::var("CARGO_CFG_TARGET_OS").as_deref(), Ok("linux"));

    let source = media_dir.as_ref().join("peer.cpp");
    let out = env::var_os("OUT_DIR").expect("Cargo OUT_DIR");
    let out = Path::new(&out);
    let object = out.join("unikit_rustra_peer_media.o");
    let archive = out.join("libunikit_rustra_peer_media.a");
    println!("cargo:rerun-if-changed={}", source.display());
    println!("cargo:rerun-if-env-changed=CXX");
    println!("cargo:rerun-if-env-changed=AR");
    run(
        Command::new(env::var_os("CXX").as_deref().unwrap_or(OsStr::new("c++")))
            .args([
                "-std=c++17",
                "-O2",
                "-fPIC",
                "-fvisibility=hidden",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-pthread",
                "-c",
            ])
            .arg(source)
            .arg("-o")
            .arg(&object),
    );
    run(
        Command::new(env::var_os("AR").as_deref().unwrap_or(OsStr::new("ar")))
            .arg("crs")
            .arg(archive)
            .arg(object),
    );
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=unikit_rustra_peer_media");
    println!("cargo:rustc-link-lib=dylib=datachannel");
    println!("cargo:rustc-link-lib=dylib=opus");
    println!("cargo:rustc-link-lib=dylib=avcodec");
    println!("cargo:rustc-link-lib=dylib=swscale");
    println!("cargo:rustc-link-lib=dylib=avutil");
    println!("cargo:rustc-link-lib=dylib=stdc++");
}

fn run(command: &mut Command) {
    let status = command
        .status()
        .unwrap_or_else(|error| panic!("{command:?}: {error}"));
    assert!(status.success(), "{command:?}: {status}");
}
