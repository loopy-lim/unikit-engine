import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {CLAY_PATCH} from './clay-sdk.mjs';

export const ANDROID_SOURCE = 'efcad1ae9d18fc2f773763b7090826d943290bbb';
const root = fileURLToPath(new URL('../', import.meta.url));
const dest = join(root, '.build/clay-mobile-sdk/android-arm64');
const patch = join(root, 'runtime/rust/clay-mobile/android.patch');
const gn = join(root, 'runtime/rust/clay-mobile/android.gn');
const library = 'liblynx_clay_windowless.so';
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const file = path => lstatSync(path, {throwIfNoEntry: false})?.isFile();
const files = [library, 'icudtl.dat', 'UNIKIT-CHANGES'];

export function configureNDK(env) {
  env.ANDROID_HOME = resolve(env.ANDROID_HOME || env.ANDROID_SDK_ROOT || join(homedir(), process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk'));
  env.ANDROID_NDK = env.ANDROID_NDK_PATH = join(env.ANDROID_HOME, 'ndk/27.1.12297006');
  if (!file(join(env.ANDROID_NDK, 'source.properties'))) throw new Error(`Missing Android NDK: ${env.ANDROID_NDK}`);
}

export function patchAndroid(src, env, shutdown) {
  const apply = (...args) => execFileSync('git', ['apply', ...args, patch, shutdown], {cwd: src, env});
  if (!existsSync(join(src, 'platform/android/clay_windowless/BUILD.gn'))) apply();
  apply('--reverse', '--check');
  return {args: readFileSync(gn, 'utf8'), target: 'platform/android/clay_windowless:lynx_clay_windowless', asset: library};
}

export function androidClaySDK(dir = dest) {
  const manifest = join(dir, 'clay-sdk.json');
  if (!lstatSync(dir, {throwIfNoEntry: false})?.isDirectory() || !file(manifest)) throw new Error('Missing Android Clay SDK: run npm run clay:android');
  const info = JSON.parse(readFileSync(manifest, 'utf8'));
  if (info.source !== ANDROID_SOURCE || info.shutdown !== CLAY_PATCH || info.patch !== hash(patch) || info.gn !== hash(gn) ||
      !files.every(name => file(join(dir, name)) && hash(join(dir, name)) === info.files?.[name])) {
    throw new Error('Invalid Android Clay SDK: run npm run clay:android');
  }
  return {dir, platform: 'android-arm64', source: info.source, sha256: info.files[library]};
}

export function androidExports(binary, env) {
  const tools = join(env.ANDROID_NDK, `toolchains/llvm/prebuilt/${process.platform}-x86_64/bin`);
  const headers = execFileSync(join(tools, 'llvm-readelf'), ['-h', '-l', binary], {encoding: 'utf8'});
  const loads = headers.split('\n').filter(line => /^\s*LOAD\s/.test(line));
  if (!/Machine:\s+AArch64/.test(headers) || !loads.length || !loads.every(line => Number(line.trim().split(/\s+/).at(-1)) >= 16384)) throw new Error('Expected ARM64 Clay with 16 KiB page alignment');
  const exports = execFileSync(join(tools, 'llvm-nm'), ['-D', '--defined-only', binary], {encoding: 'utf8', maxBuffer: 16 * 1024 * 1024});
  return new Set(exports.split('\n').map(line => line.trim().split(/\s+/).at(-1)));
}

export function installAndroid(src, binary, commit, env) {
  const names = androidExports(binary, env);
  for (const [, symbol] of readFileSync(join(root, 'runtime/rust/clay/src/sdk.rs'), 'utf8').matchAll(/^    ((?:lynx|napi)_\w+):/gm)) {
    if (!names.has(symbol)) throw new Error(`Missing Clay symbol: ${symbol}`);
  }
  mkdirSync(dirname(dest), {recursive: true});
  const stage = mkdtempSync(join(dirname(dest), '.android-'));
  const previous = `${stage}-previous`;
  try {
    copyFileSync(binary, join(stage, library));
    copyFileSync(join(src, 'third_party/icu/flutter/icudtl.dat'), join(stage, 'icudtl.dat'));
    writeFileSync(join(stage, 'UNIKIT-CHANGES'), `UniKit modified Lynx ${commit} for Android ARM64 windowless software rendering, platform services, and shutdown order.\n`);
    writeFileSync(join(stage, 'clay-sdk.json'), JSON.stringify({source: commit, shutdown: CLAY_PATCH, patch: hash(patch), gn: hash(gn),
      files: Object.fromEntries(files.map(name => [name, hash(join(stage, name))]))}) + '\n');
    androidClaySDK(stage);
    const old = lstatSync(dest, {throwIfNoEntry: false});
    if (old) {
      if (!old.isDirectory() || !file(join(dest, 'clay-sdk.json'))) throw new Error(`Refusing to overwrite unmanaged directory: ${dest}`);
      renameSync(dest, previous);
    }
    try { renameSync(stage, dest); }
    catch (error) { if (old) renameSync(previous, dest); throw error; }
    if (old) rmSync(previous, {recursive: true});
    return androidClaySDK();
  } finally { rmSync(stage, {recursive: true, force: true}); }
}
