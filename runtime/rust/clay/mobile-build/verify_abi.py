#!/usr/bin/env python3
"""Verify mobile Clay windowless shared library ABI, symbols, and runtime deps."""
from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

REQUIRED_SYMBOLS = [
    "lynx_log_init",
    "lynx_windowless_renderer_create_with_finalizer",
    "lynx_windowless_renderer_bind_on_software_present",
    "lynx_windowless_renderer_bind_on_software_present_v2",
    "lynx_windowless_renderer_bind_on_post_task",
    "lynx_windowless_renderer_send_pointer_event",
    "lynx_windowless_renderer_send_key_event",
    "lynx_windowless_renderer_bind_show_text_input",
    "lynx_windowless_renderer_run_task",
    "lynx_windowless_renderer_release",
    "lynx_windowless_set_global_ui_task_runner",
    "lynx_windowless_run_ui_task",
    "lynx_view_builder_create",
    "lynx_view_builder_set_frame",
    "lynx_view_builder_set_screen_size",
    "lynx_view_builder_set_enable_js_runtime",
    "lynx_view_builder_set_icu_data_path",
    "lynx_view_builder_set_windowless_renderer",
    "lynx_view_builder_register_native_module",
    "lynx_view_builder_release",
    "lynx_view_client_create",
    "lynx_view_client_bind_on_received_error",
    "lynx_view_client_release",
    "lynx_view_add_client",
    "lynx_view_create",
    "lynx_view_release",
    "lynx_view_set_frame",
    "lynx_view_update_screen_metrics",
    "lynx_view_load_lynx_ml",
    "lynx_view_update_data",
    "lynx_template_data_create_from_json",
    "lynx_template_data_release",
    "lynx_update_meta_create",
    "lynx_update_meta_set_update_data",
    "lynx_update_meta_release",
    "napi_create_function_weak",
    "napi_create_uint32_weak",
    "napi_set_named_property_weak",
    "napi_get_cb_info_weak",
    "napi_get_value_string_utf8_weak",
]

ALLOWED_ANDROID_NEEDED = {
    "libandroid.so",
    "libc.so",
    "libc++_shared.so",
    "libdl.so",
    "libEGL.so",
    "libGLESv2.so",
    "liblog.so",
    "libm.so",
    "libz.so",
}


def run_capture(cmd):
    return subprocess.check_output(cmd, text=True)


def verify_android(lib: Path, include_dir: Path | None, ndk: Path):
    host_tag = "darwin-x86_64" if sys.platform == "darwin" else "linux-x86_64"
    bin_dir = ndk / "toolchains" / "llvm" / "prebuilt" / host_tag / "bin"
    readelf = bin_dir / "llvm-readelf"
    nm = bin_dir / "llvm-nm"
    clangxx = bin_dir / "aarch64-linux-android22-clang++"

    header = run_capture([str(readelf), "-h", str(lib)])
    assert "ELF64" in header and "AArch64" in header and "DYN" in header, (
        f"Unexpected ELF header:\n{header}"
    )

    phdrs = run_capture([str(readelf), "-l", str(lib)])
    loads = [line for line in phdrs.splitlines() if line.strip().startswith("LOAD")]
    assert loads, "No ELF LOAD segments found"
    for line in loads:
        align = line.strip().split()[-1]
        assert int(align, 16) >= 0x4000, f"LOAD segment not 16KiB aligned: {line}"

    dyn = run_capture([str(readelf), "-d", str(lib)])
    needed = set(re.findall(r"Shared library: \[([^\]]+)\]", dyn))
    unexpected = needed - ALLOWED_ANDROID_NEEDED
    assert not unexpected, f"Unexpected Android DT_NEEDED libs: {sorted(unexpected)}"

    exported_out = run_capture([str(nm), "-gD", "--defined-only", "-f", "posix", str(lib)])
    exported = {line.split()[0] for line in exported_out.splitlines() if line.strip()}
    missing = [s for s in REQUIRED_SYMBOLS if s not in exported]
    assert not missing, f"Missing required exported symbols: {missing}"

    undef_out = run_capture([str(nm), "-gD", "-u", "-f", "posix", str(lib)])
    undef = [line.split()[0] for line in undef_out.splitlines() if line.strip()]
    jni_undef = [s for s in undef if "JNI" in s or "Java_" in s]
    assert not jni_undef, f"Unexpected undefined JNI symbols: {jni_undef}"

    if include_dir is not None:
        check_cc = Path(__file__).resolve().parent / "abi_link_check.cc"
        with tempfile.TemporaryDirectory() as tmp:
            out_bin = Path(tmp) / "abi_link_check"
            subprocess.run(
                [
                    str(clangxx),
                    "-std=c++17",
                    "-DUSE_WEAK_SUFFIX_NAPI=1",
                    f"-I{include_dir}",
                    str(check_cc),
                    f"-L{lib.parent}",
                    f"-l{lib.stem.removeprefix('lib')}",
                    "-Wl,-rpath,$ORIGIN",
                    "-o",
                    str(out_bin),
                ],
                check=True,
            )

    print(
        f"PASS android-arm64: {lib} ({lib.stat().st_size} bytes), "
        f"16KiB aligned ({len(loads)} LOAD), "
        f"NEEDED={sorted(needed)}, "
        f"symbols={len(REQUIRED_SYMBOLS)}/{len(REQUIRED_SYMBOLS)} "
        f"(total exported={len(exported)}, undef={len(undef)}, jni_undef=0)"
    )


def verify_ios(lib: Path, include_dir: Path | None, label: str):
    simulator = label.startswith("ios-sim-")
    arch = "x86_64" if label == "ios-sim-x64" else "arm64"
    file_out = run_capture(["file", str(lib)])
    assert f"Mach-O 64-bit dynamically linked shared library {arch}" in file_out, (
        f"Unexpected Mach-O type: {file_out}"
    )

    vtool_out = run_capture(["xcrun", "vtool", "-show-build", str(lib)])
    expected_platform = "IOSSIMULATOR" if simulator else "IOS"
    assert expected_platform in vtool_out, (
        f"Expected Mach-O platform {expected_platform}, got:\n{vtool_out}"
    )

    otool_out = run_capture(["xcrun", "otool", "-L", str(lib)])
    deps = [line.strip().split()[0] for line in otool_out.splitlines()[1:] if line.strip()]
    non_system = [
        d for d in deps
        if not d.startswith("/System/Library/")
        and not d.startswith("/usr/lib/")
        and not d.startswith("@rpath/")
    ]
    assert not non_system, f"Unexpected non-system iOS dylib deps: {non_system}"

    nm_out = run_capture(["xcrun", "nm", "-gU", "-f", "posix", str(lib)])
    exported = {
        line.split()[0].lstrip("_") for line in nm_out.splitlines() if line.strip()
    }
    missing = [s for s in REQUIRED_SYMBOLS if s not in exported]
    assert not missing, f"Missing required exported symbols: {missing}"

    if include_dir is not None:
        sdk = "iphonesimulator" if simulator else "iphoneos"
        target = f"{arch}-apple-ios13.0-simulator" if simulator else "arm64-apple-ios13.0"
        check_cc = Path(__file__).resolve().parent / "abi_link_check.cc"
        with tempfile.TemporaryDirectory() as tmp:
            out_bin = Path(tmp) / "abi_link_check"
            subprocess.run(
                [
                    "xcrun",
                    "--sdk",
                    sdk,
                    "clang++",
                    "-target",
                    target,
                    "-std=c++17",
                    "-DUSE_WEAK_SUFFIX_NAPI=1",
                    f"-I{include_dir}",
                    str(check_cc),
                    str(lib),
                    "-Wl,-rpath,@executable_path",
                    "-o",
                    str(out_bin),
                ],
                check=True,
            )

    print(
        f"PASS {label}: {lib} ({lib.stat().st_size} bytes), "
        f"platform={expected_platform}, deps={len(deps)}, "
        f"symbols={len(REQUIRED_SYMBOLS)}/{len(REQUIRED_SYMBOLS)} "
        f"(total exported={len(exported)})"
    )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--platform",
        required=True,
        choices=["android-arm64", "ios-sim-arm64", "ios-sim-x64", "ios-device-arm64"],
    )
    parser.add_argument("--library", required=True, type=Path)
    parser.add_argument("--include-dir", type=Path)
    parser.add_argument("--android-ndk", type=Path)
    args = parser.parse_args()

    if args.platform == "android-arm64":
        ndk = args.android_ndk or Path(os.environ.get("ANDROID_NDK", ""))
        if not ndk.is_dir():
            sys.exit("error: --android-ndk or ANDROID_NDK is required for android-arm64")
        verify_android(args.library, args.include_dir, ndk)
    else:
        verify_ios(args.library, args.include_dir, args.platform)


if __name__ == "__main__":
    main()
