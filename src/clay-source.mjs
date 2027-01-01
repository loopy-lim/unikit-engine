import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {availableParallelism} from 'node:os';
import {delimiter, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {CLAY_CACHE_PATCH, CLAY_COMMIT, CLAY_DIR, CLAY_FONTCONFIG, CLAY_PATCH, CLAY_PLATFORMS, clayHost, claySDK, installBuiltClaySDK} from './clay-sdk.mjs';
import {ANDROID_SOURCE as mobileSource, configureNDK, installAndroid, patchAndroid} from './clay-android.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const patch = join(root, 'runtime/rust/clay/shutdown.patch');
const cachePatch = join(root, 'runtime/rust/clay/no-bts-cache.patch');
const origin = 'https://github.com/lynx-family/lynx.git';
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const windows = process.platform === 'win32';

export function sourceTarget(platform) {
  if (!Object.hasOwn(CLAY_PLATFORMS, platform)) throw new Error(`Unsupported Clay source platform: ${platform}`);
  const [os, arch] = platform.split('-');
  const path = {darwin: 'darwin/macos', linux: 'linux', win32: 'windows'}[os];
  const args = {
    target_cpu: arch, enable_clay_standalone: true, disable_visibility_hidden: true,
    use_ndk_static_cxx: false, enable_linker_map: false, enable_clay: true, is_headless: true,
    skia_enable_flutter_defines: true, skia_use_dng_sdk: false, skia_use_sfntly: false,
    skia_enable_pdf: false, skia_enable_svg: true, enable_svg: true, skia_enable_skottie: true,
    skia_use_x11: false, skia_use_wuffs: true, skia_use_expat: true, skia_use_fontconfig: os === 'linux',
    ...(os === 'linux' && {flutter_use_fontconfig: true}),
    clay_enable_skshaper: true, skia_use_icu: true, allow_deprecated_api_calls: true,
    stripped_symbols: true, is_official_build: true, enable_lto: false, enable_lepusng_worklet: true,
    enable_napi_binding: true, enable_inspector: true, jsengine_type: 'quickjs', is_debug: false,
    ...(os !== 'linux' && {desktop_enable_embedder_layer: true}),
    ...(os === 'win32' ? {is_clang: true, enable_libcpp_abi_namespace_cr: true}
      : {skia_gl_standard: '', use_clang_static_analyzer: false, use_flutter_cxx: os === 'linux'}),
    ...(os === 'darwin' && {skia_use_metal: true, shell_enable_metal: true}),
  };
  return {target: `platform/${path}:package_sdk`, asset: CLAY_PLATFORMS[platform].asset,
    args: Object.entries(args).map(([key, value]) => `${key} = ${JSON.stringify(value)}\n`).join('')};
}

function run(cwd, env, cmd, args, capture = false) {
  return execFileSync(cmd, args, {cwd, env, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit'});
}

function checkout(work, env, commit) {
  const src = join(work, commit === CLAY_COMMIT ? 'lynx' : 'mobile');
  if (hash(patch) !== CLAY_PATCH) throw new Error('Unexpected Clay shutdown patch');
  if (!existsSync(src)) {
    const fresh = mkdtempSync(join(work, 'checkout-'));
    try {
      const git = (...args) => run(fresh, env, 'git', args);
      git('init', '--quiet');
      git('config', 'core.autocrlf', 'false');
      git('remote', 'add', 'origin', origin);
      git('fetch', '--depth=1', 'origin', commit);
      git('checkout', '--detach', commit);
      renameSync(fresh, src);
    } finally { rmSync(fresh, {recursive: true, force: true}); }
  }
  if (!lstatSync(src).isDirectory() || !lstatSync(join(src, '.git')).isDirectory() ||
      run(src, env, 'git', ['rev-parse', 'HEAD'], true).trim() !== commit) {
    throw new Error(`Expected a dedicated Lynx checkout at ${commit}: ${src}`);
  }
  return src;
}

function patchDesktop(src, env) {
  if (hash(cachePatch) !== CLAY_CACHE_PATCH) throw new Error('Unexpected Clay cache patch');
  const changes = run(src, env, 'git', ['diff', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '--abbrev=7', 'HEAD'], true);
  const shutdown = readFileSync(patch, 'utf8');
  const cache = readFileSync(cachePatch, 'utf8');
  const previous = cache.slice(cache.indexOf('diff --git a/core/renderer/template_assembler.cc '));
  if (!changes) run(src, env, 'git', ['apply', patch, cachePatch]);
  else if (changes === shutdown) run(src, env, 'git', ['apply', cachePatch]);
  else if (changes === shutdown + previous) run(src, env, 'git', ['apply', '--include=clay/ui/*', cachePatch]);
  else if (changes !== shutdown + cache) throw new Error(`Unexpected edits in ${src}; choose a fresh --work-dir`);
}

function linuxFontconfig(src) {
  const source = join(root, 'runtime/rust/clay/fontconfig.gn');
  const dir = join(src, 'build/secondary/third_party/fontconfig');
  const target = join(dir, 'BUILD.gn');
  if (hash(source) !== CLAY_FONTCONFIG) throw new Error('Unexpected Clay fontconfig definition');
  if (existsSync(join(src, 'third_party/fontconfig/BUILD.gn'))) throw new Error('Unexpected Lynx fontconfig override');
  mkdirSync(dir, {recursive: true});
  if (!existsSync(target)) writeFileSync(target, readFileSync(source), {flag: 'wx'});
  if (!lstatSync(target).isFile() || hash(target) !== CLAY_FONTCONFIG) {
    throw new Error('Unexpected Clay fontconfig target');
  }
}

function dependencies(work, src, env, python, commit) {
  const mobile = commit === mobileSource;
  const habitat = mobile ? '0.3.151' : '0.3.150';
  env.HABITAT_VERSION = habitat;
  const venv = join(work, 'venv');
  const bin = join(venv, windows ? 'Scripts' : 'bin');
  if (!existsSync(join(venv, 'pyvenv.cfg'))) run(work, env, python, ['-m', 'venv', venv]);
  env.PATH = bin + delimiter + env.PATH;
  env.VIRTUAL_ENV = venv;
  const tool = windows ? 'hab.exe' : 'hab.pex';
  const expected = mobile ? '7f60bf5726a376733841ce1ae5801f2e39b7e454d80f57aefaa9b5d703f1b4b6'
    : windows ? '79e1fb1a7000cc87c06911e5123931eeb89d9f52086881257cd7eaaf61c03dd9' : '863a8ec58b7eed76b41ef2200a84b9e7ca020bb35b2293147cc659dcbd6b0c9c';
  const path = join(work, mobile ? `hab-${habitat}.pex` : tool);
  if (!existsSync(path)) {
    const temp = `${path}.${process.pid}.part`;
    try {
      run(work, env, 'curl', ['--fail', '--location', '--proto', '=https', '--retry', '2', '--max-time', '180', '-o', temp,
        `https://github.com/lynx-family/habitat/releases/download/${habitat}/${tool}`]);
      if (hash(temp) !== expected) throw new Error('Habitat checksum mismatch');
      renameSync(temp, path);
    } finally { rmSync(temp, {force: true}); }
  }
  if (hash(path) !== expected) throw new Error('Habitat checksum mismatch');
  const installed = join(work, `deps-${commit}-${clayHost()}`);
  if (existsSync(installed) && existsSync(join(src, 'buildtools/gn')) && existsSync(join(src, 'third_party/icu/flutter/icudtl.dat'))) return;
  const py = join(bin, windows ? 'python.exe' : 'python3');
  run(src, env, py, ['-m', 'pip', 'install', '-r', 'tools/vpython_tools/requirements.txt']);
  run(src, env, windows ? path : py, [...(windows ? [] : [path]), 'sync', '.', '--target', 'clay', '--no-history', '--disable-ignore']);
  writeFileSync(installed, `${commit}\n`);
}

export function prepareMobileSource(work, env, python) {
  const src = checkout(work, env, mobileSource);
  dependencies(work, src, env, python, mobileSource);
  return src;
}

function main(argv) {
  const {values} = parseArgs({args: argv, options: {help: {type: 'boolean'}, 'work-dir': {type: 'string'}, jobs: {type: 'string'}, python: {type: 'string'}, rebuild: {type: 'boolean'}, android: {type: 'boolean'}}});
  if (values.help) return console.log('clay-source [--android] [--work-dir PATH] [--jobs N] [--python PYTHON] [--rebuild]');
  const platform = clayHost();
  if (values.android && windows) throw new Error('Android Clay requires a macOS or Linux build host');
  const commit = values.android ? mobileSource : CLAY_COMMIT;
  const work = resolve(values['work-dir'] ?? join(root, '.build', 'clay-build-src'));
  const jobs = Number(values.jobs ?? Math.min(availableParallelism(), 10));
  if (!Number.isInteger(jobs) || jobs < 1 || jobs > 128) throw new Error('Expected --jobs 1..128');
  const verify = dir => run(root, process.env, process.execPath, ['test/clay/shutdown.mjs', dir]);
  if (!values.android && !values.rebuild && existsSync(join(CLAY_DIR, 'clay-sdk', 'shutdown.patch'))) {
    const sdk = claySDK(CLAY_DIR);
    if (!sdk.source) throw new Error('Expected a locally built Clay SDK');
    if (!sdk.cachePatch) throw new Error('Clay SDK predates the cache fix; run bun run clay:build -- --rebuild');
    verify(CLAY_DIR);
    return console.log(JSON.stringify(sdk));
  }
  const env = {...process.env, HOME: join(work, 'home'), GIT_TERMINAL_PROMPT: '0'};
  const android = values.android;
  if (android) configureNDK(env);
  mkdirSync(env.HOME, {recursive: true});
  const src = checkout(work, env, commit);
  dependencies(work, src, env, values.python ?? (windows ? 'python' : 'python3'), commit);
  if (!android) patchDesktop(src, env);
  if (!android && platform === 'linux-x64') linuxFontconfig(src);
  const {args, asset, target} = android ? patchAndroid(src, env, patch) : sourceTarget(platform);
  const out = android ? 'out/UniKitAndroid' : 'out/UniKit';
  mkdirSync(join(src, out), {recursive: true});
  writeFileSync(join(src, out, 'args.gn'), args);
  const tool = (name, ...args) => run(src, env, windows ? 'pwsh' : 'bash', windows
    ? ['-NoProfile', '-File', 'tools/env.ps1', `buildtools/${name}/${name}.exe`, ...args]
    : ['tools/env.sh', '--', `buildtools/${name}/${name}`, ...args]);
  tool('gn', 'gen', out, `--root-target=//${target}`);
  tool('ninja', '-j', String(jobs), '-C', out, target);
  const sdk = android ? installAndroid(src, join(src, out, asset), commit, env) : installBuiltClaySDK(join(src, out, asset), patch, {verify, cachePatch});
  console.log(JSON.stringify(sdk));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(`clay-source: ${error.message}`); process.exitCode = 1; }
}
