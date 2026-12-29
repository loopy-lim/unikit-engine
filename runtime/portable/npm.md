# @unikit-bridge/engine

Run an existing React Native app on your Mac without a WebView. Install the local archive in a trusted app with its dependencies installed:

```sh
npm install -D /path/to/unikit-bridge-engine-0.1.0-alpha.0.tgz
npx unikit-engine
```

No UniKit config file is needed. The CLI uses the current folder, the name in `app.json` (or `package.json` if `app.json` is absent), and `main` or `index` as the entry. Use `--app` and `--entry` to override them.

This package uses Hermes, a statically linked Rustra core and Skia with Metal on Apple Silicon, macOS 26 or later. It requires Node.js 22.13+, 24.3+ or 26+. This alpha targets React 19.3.0, React Native 0.89.1, Metro 0.88.2 and @react-native/metro-config 0.89.1.

`unikit-desktop` remains an alias. This package does not install or replace the Starter `unikit` command.

`dev` compiles an iOS production bundle to Hermes bytecode. Use `build --update-key public.pem` to opt into [signed bytecode updates](https://github.com/loopy-lim/unikit-engine/blob/main/docs/macos.md#hermes-ota). `build` creates a standalone `.app` in `dist/`. `package` rebuilds the app and creates a DMG. The builder uses local ad hoc signing for your app. You need your own Developer ID and notarization for distribution. This prebuilt package does not support Bun AOT, external native modules or Fast Refresh.

React Native `fetch`, `XMLHttpRequest` and `WebSocket` work without an adapter. Use HTTPS or WSS. HTTP requests are limited to 1 MiB per body and 4 MiB per response. `Blob`, `FileReader`, multipart `FormData` and in-memory session cookies are supported. Upload `Blob` data, `data:` URIs or packaged `file:///assets/` files. Use `credentials: 'omit'` to disable cookies. Redirects and compressed responses are not supported. See [network limits](https://github.com/loopy-lim/unikit-engine/blob/main/docs/macos.md#hermes-네트워크).

See [macOS support and tests](https://github.com/loopy-lim/unikit-engine/blob/main/docs/macos.md) and `prebuilt/licenses/` for third-party notices. No open-source license has been granted for UniKit Engine itself.
