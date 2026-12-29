# Standalone Android host (Rust renderer + WebView JS runtime)

This describes `--engine rust` and the `--engine clay --standalone` comparison host. The default mobile Clay build uses the [app's React Native Gradle project](../../../docs/clay.md#모바일-rn-프로젝트-통합). It shares the JNI entry points but does not install this Activity, the WebView worker, or the service adapters.

Builds an installable, debug-signed ARM64 APK around an unmodified React Native bundle.
The RN bundle runs in a dedicated Web Worker inside an off-screen `WebView`; a Rust cdylib
wraps `unikit_mobile::Mobile` (same `unikit-renderer` as desktop and iOS) over JNI; a plain
`View` draws the Rust pixels and turns touch into `click`/`wheel` messages. There is no C++.

```sh
runtime/rust/android/build.sh .build/mobile-app .build/mobile.apk dev.unikit.example
adb install -r .build/mobile.apk
adb shell am start -n dev.unikit.example/dev.unikit.host.UnikitActivity
```

`INPUT_DIR` holds `bridge.js`, `app.bundle.js` and an optional `assets/` directory (the files
behind `file:///assets/`). The script needs only the local SDK (`ANDROID_HOME`, platform 35,
build-tools), NDK (`ANDROID_NDK_HOME`, default `ndk/29.0.14206865`), a JDK and cargo; it runs
`aapt2`, `javac --release 8`, `d8`, `zipalign` and `apksigner` directly, with no Gradle. Artifacts
land in `.build/android-host/` (work dir, cargo target dir, generated debug keystore).

## Layout

| Piece | Path |
| --- | --- |
| JNI cdylib (`UnikitNative`: create/resize/handle/pixels/destroy) | `src/lib.rs`, standalone `[workspace]` with `unikit-mobile = { path = "../mobile" }` |
| Activity, pixel view, host glue | `java/dev/unikit/host/{UnikitActivity,UnikitView,Host}.java` |
| WebView shell: `index.html`, main-frame relay, worker that loads `bridge.js` | `web/` |
| Manifest template (`__APP_ID__`, `VIBRATE`, optional `INTERNET`) | `AndroidManifest.xml` |
| Emulator checks: fixture bridge, PNG pixel sampler, smoke script | `test/rust/android-host/` |

## Bridge contract

The worker runs `worker.js`, which defines the host globals before `importScripts('/bridge.js')`:
`__unikitPost(json)` (to Rust, queued), `__unikitNow()` (monotonic ms captured before RN replaces
`performance`), `__unikitWake(delayMs)` (replaces the previous one-shot timer, `-1` cancels; the
timer invokes `__unikitTick()`), `__unikitLog(text)` and `__unikitLoadApp()` (evaluates
`app.bundle.js` once in the worker global scope). The bundle then receives `__unikitStart(w, h, scale)`
once, `__unikitReceive(json)` for every Rust response or host event, and `__unikitClose()`.

Native input and events follow the desktop protocol: a tap is `{"type":"click","x","y"}` in logical
pixels; a drag is `{"type":"wheel","point":[x,y],"delta":[dx,dy]}` where positive deltas scroll
towards the end of the content. On resize Rust is resized first, then
`{"type":"size","width","height","scale"}` is delivered. Window focus becomes `focus` events.

## Threading

- UI thread: touch, `Bitmap.setPixels`, `evaluateJavascript`, the wake timer (`Handler`).
- `unikit-rust` `HandlerThread`: every `UnikitNative` call, including asset extraction; frames are
  copied into pooled `int[]` buffers and handed to the UI thread.
- WebView renderer: the page's relay script forwards strings between the worker and the
  `@JavascriptInterface` object; the worker owns the RN runtime.

## Network and isolation

- CLI builds generate `network.enabled` in the build input to request `INTERNET` for the Rust transport. The offline fixture omits it. Both builds request `VIBRATE` for the RN vibration API. The WebView cannot fetch remote resources in either mode. RN networking messages go through the same Rust client and HTTPS/WSS policies as the desktop host. Use only trusted apps.
- `WebSettings`: no file or content access, network loads blocked, no DOM storage, no geolocation,
  no multiple windows, safe browsing off.
- `shouldInterceptRequest` serves exactly `index.html`, `relay.js`, `worker.js`, `services.js`, `bridge.js` and
  `app.bundle.js` from APK assets under `https://unikit.local/`; everything else receives a 404 and
  a `BLOCKED` log line. `shouldOverrideUrlLoading` refuses all navigation.
- A Content-Security-Policy on the page and on the worker response allows scripts only from the
  origin and `connect-src 'none'`. The JavaScript interface exposes no URL loading.
- Workers have no `window` or `document`; `react-native/setup-env` installs the `globalThis`
  aliases the bundle expects.

## Platform services

The worker registers `ToastAndroid`, `Vibration`, text-only `ShareModule` and `Clipboard`, and `AccessibilityInfo` queries and announcements. The relay and Java each validate the operation and its arguments. Clipboard reads use plain text only, not content URIs. Text shares open a chooser and do not confirm delivery. Access to the clipboard depends on application focus and OS policy.

## Limits

- Debug signature only; release signing is out of scope.
- `TextInput` accepts hardware keys and `InputConnection` composition/commit events. Surrounding text,
  arbitrary IME selection updates, a virtual accessibility tree, back gestures, momentum scrolling
  and `Animated` native drivers are incomplete.
- Frames are rendered at logical resolution and scaled with bilinear filtering.
- One window, one surface, portrait or landscape as reported by the view size.
