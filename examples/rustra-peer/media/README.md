# Linux loopback WebRTC media peer

`Peer` opens bidirectional Opus audio and H.264 video tracks on one bundled libdatachannel connection (ICE, DTLS, and SRTP). Pass `offer()` to a second `Peer`'s `accept()`, then pass the returned SDP to the first peer's `answer()`. Both descriptions include the completed ICE candidate; there is no trickle signaling. `connected()` requires an open WebRTC connection and both tracks. It can become true after `answer()` returns, so poll it from the adapter's worker rather than blocking the app's JS thread. Drop the peer to hang up. A new call needs a new peer.

- `send_frame()` encodes exactly 960 mono `i16` PCM samples at 48 kHz (20 ms). `send_test_frame()` sends a generated 1 kHz tone without opening a device.
- `send_video()` encodes tightly packed, top-to-bottom RGB24 frames at `WIDTH` × `HEIGHT` (160 × 120, 57,600 bytes). Send one frame per 200 ms (5 fps). FFmpeg converts to YUV420p and libx264 encodes independent IDR frames with in-band SPS/PPS. Received RGB24 is lossy; do not expect byte identity.

The caller provides and paces the input. `receive_frame()` and `receive_video()` return `Ok(None)` if no frame is queued. The audio and video receive queues hold up to 16 and 4 frames respectively, dropping the oldest on overflow.

## Build and link

- Use a native Linux Rust 2024 crate, a C++17 compiler, and `ar` (`CXX` and `AR` can select different executables).
- Install the media-enabled **libdatachannel 0.24** development headers and shared library built with **libjuice**. Its `bindAddress` option is not supported by the libnice backend. Also install the development headers and libraries for Opus and FFmpeg (`libavcodec`, `libswscale`, `libavutil`). The FFmpeg build must provide the `libx264` software encoder and `h264` software decoder. Verified with Arch's `libdatachannel 0.24.5-2`, `opus 1.6.1-1`, and FFmpeg libraries `63.1.102` / `10.1.102` / `61.1.102` in the default system paths. No Rust dependencies or vendored libraries are required.
- Copy this directory as `media/` next to `Cargo.toml`, or adjust the paths to point to the original directory. Use this crate-root `build.rs` (or add the call to your existing one):

  ```rust
  #[path = "media/build.rs"]
  mod media_build;

  fn main() {
      media_build::build("media");
  }
  ```

  Add to `src/lib.rs`:

  ```rust
  #[path = "../media/mod.rs"]
  pub mod media;
  ```

- For a Rust `staticlib`, Cargo bundles the C++ shim into the archive, not the shared native libraries. Link the native libraries **after** the Rust plugin archive. Use the C++ compiler driver with libstdc++ (or link `-lstdc++` explicitly). Example for a minimal host on this machine:

  ```sh
  c++ -o host host.o target/release/libplugin.a \
    -ldatachannel -lopus -lavcodec -lswscale -lavutil -ldl -pthread -lm
  ```

  `cargo rustc --release -- --print native-static-libs` prints the complete list for a particular crate/toolchain. The loader must find these shared libraries and their transitive dependencies. The shim does not link libx264 directly; libavcodec provides access to its configured encoder.

## Verify

Run `cargo test --offline` in the wrapping crate. The transport test creates two peers, exchanges complete SDP, then sends audio and video concurrently in both directions. It checks distinct decoded Opus frequencies and RGB patch colors and positions on changing, contrasting H.264 frames. It also rejects invalid SDP and exercises cleanup with an unanswered offer. To run the same test with only loopback available:

```sh
unshare -Urn sh -ec 'ip link set lo up; "$1" --nocapture' sh /absolute/path/to/test-executable
```

## Limits

This same-host SDP profile accepts one IPv4 loopback UDP host candidate shared by both tracks. It is intended for trusted local signaling between these peers, not arbitrary SDP or inbound network requests. It does not configure STUN/TURN servers or open a signaling connection. LAN and cross-machine calls, camera and audio devices, jitter buffering, A/V synchronization, bitrate adaptation, and device permissions are outside this module.
