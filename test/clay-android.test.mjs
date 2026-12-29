import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {ANDROID_SOURCE, androidClaySDK, configureNDK} from '../src/clay-android.mjs';
import {CLAY_PATCH} from '../src/clay-sdk.mjs';

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'unikit-android-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  return root;
}

test('Android source build uses the specified SDK and a fixed NDK, independently of the JNI compiler', t => {
  const root = temp(t);
  const env = {ANDROID_SDK_ROOT: root, ANDROID_NDK_HOME: join(root, 'other')};
  assert.throws(() => configureNDK(env), /Missing Android NDK/);
  const ndk = join(root, 'ndk/27.1.12297006');
  mkdirSync(ndk, {recursive: true});
  writeFileSync(join(ndk, 'source.properties'), 'Pkg.Revision = 27.1.12297006');
  configureNDK(env);
  assert.equal(env.ANDROID_NDK, ndk);
  assert.equal(env.ANDROID_NDK_PATH, ndk);
  assert.equal(env.ANDROID_NDK_HOME, join(root, 'other'));
});

test('Android Clay refuses missing, mismatched and damaged SDKs before APK packaging', t => {
  const dir = temp(t);
  const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
  const manifest = join(dir, 'clay-sdk.json');
  assert.throws(() => androidClaySDK(dir), /Missing Android Clay SDK/);
  const files = {};
  for (const file of ['icudtl.dat', 'liblynx_clay_windowless.so', 'UNIKIT-CHANGES']) {
    writeFileSync(join(dir, file), file);
    files[file] = hash(join(dir, file));
  }
  const info = {files, source: ANDROID_SOURCE, shutdown: CLAY_PATCH, patch: hash('runtime/rust/clay-mobile/android.patch'), gn: hash('runtime/rust/clay-mobile/android.gn')};
  for (const key of ['patch', 'gn', 'source', 'shutdown']) {
    writeFileSync(manifest, JSON.stringify({...info, [key]: 'old'}));
    assert.throws(() => androidClaySDK(dir), /Invalid Android Clay SDK/);
  }
  writeFileSync(manifest, JSON.stringify(info));
  assert.equal(androidClaySDK(dir).source, ANDROID_SOURCE);
  writeFileSync(join(dir, 'icudtl.dat'), 'changed');
  assert.throws(() => androidClaySDK(dir), /Invalid Android Clay SDK/);
});
