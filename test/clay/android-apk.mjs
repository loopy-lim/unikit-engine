import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {androidClaySDK, androidExports, configureNDK} from '../../src/clay-android.mjs';

assert.equal(process.argv.length, 3, 'Usage: node test/clay/android-apk.mjs PATH.apk');
const apk = resolve(process.argv[2]);
const {dir} = androidClaySDK();
const env = {...process.env};
configureNDK(env);
const entries = execFileSync('unzip', ['-Z1', apk], {encoding: 'utf8'}).trimEnd().split(/\r?\n/);
const asset = name => {
  assert.equal(entries.filter(entry => entry === name).length, 1, name);
  return execFileSync('unzip', ['-p', apk, name], {maxBuffer: 128 * 1024 * 1024});
};
for (const file of ['icudtl.dat', 'UNIKIT-CHANGES', 'liblynx_clay_windowless.so']) {
  const folder = file.endsWith('.so') ? 'lib/arm64-v8a' : 'assets/clay';
  assert.ok(asset(`${folder}/${file}`).equals(readFileSync(join(dir, file))), `SDK mismatch: ${file}`);
}
if (entries.includes('assets/clay/fabric.json')) {
  assert.ok(!entries.some(name => name.startsWith('assets/unikit/')));
  assert.ok(asset('assets/index.android.bundle').length);
  assert.ok(entries.includes('lib/arm64-v8a/libreactnative.so'));
  const dex = Buffer.concat(entries.filter(name => /^classes\d*\.dex$/.test(name)).map(asset));
  for (const name of ['dev/unikit/host/ClayRoot', 'com/facebook/react/ReactActivity', 'com/facebook/react/fabric/FabricUIManager']) assert.ok(dex.includes(name), name);
  assert.ok(!dex.includes('dev/unikit/host/UnikitActivity'));
  const renderer = asset('lib/arm64-v8a/libunikit_android.so');
  assert.ok(renderer.includes('Fabric renderer accepts only commit and tick'));
  for (const symbol of ['lynx_windowless_renderer_send_pointer_event', 'lynx_windowless_renderer_send_key_event',
    'lynx_windowless_renderer_bind_show_text_input', '__AddEventListener', 'getScrollInfo', 'clipboardResult']) {
    assert.ok(!renderer.includes(symbol), `Standalone code in Fabric renderer: ${symbol}`);
  }
} else {
  for (const file of ['worker.js', 'relay.js', 'services.js']) {
    assert.ok(asset(`assets/unikit/${file}`).equals(readFileSync(`runtime/rust/android/web/${file}`)), `Host mismatch: ${file}`);
  }
  for (const file of ['classes.dex', 'assets/unikit/bridge.js', 'assets/unikit/app.bundle.js']) assert.ok(asset(file).length, file);
}
const work = mkdtempSync(join(tmpdir(), 'clay-jni-'));
try {
  const cpp = join(work, 'libc++_shared.so');
  writeFileSync(cpp, asset('lib/arm64-v8a/libc++_shared.so'));
  androidExports(cpp, env);
  androidExports(join(dir, 'liblynx_clay_windowless.so'), env);
  const jni = join(work, 'libunikit_android.so');
  writeFileSync(jni, asset('lib/arm64-v8a/libunikit_android.so'));
  const symbols = androidExports(jni, env);
  const java = readFileSync('runtime/rust/android/java/dev/unikit/host/UnikitNative.java', 'utf8');
  const methods = [...java.matchAll(/static native \w+ (\w+)\(/g)];
  assert.ok(methods.length);
  for (const [, name] of methods) assert.ok(symbols.has(`Java_dev_unikit_host_UnikitNative_${name}`), name);
  console.log(`Clay APK: matching SDK, ICU, RN bundle and ${methods.length} ARM64 JNI exports, 16 KiB LOAD alignment (no device)`);
} finally {
  rmSync(work, {recursive: true, force: true});
}
