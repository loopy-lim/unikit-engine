#!/usr/bin/env node
import {execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmodSync, closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {availableParallelism} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {ANDROID_SOURCE, patchAndroid} from './clay-android.mjs';
import {CLAY_PATCH, CLAY_RELEASE} from './clay-sdk.mjs';
import {prepareMobileSource} from './clay-source.mjs';
import {withSetupLock} from './clay-lock.mjs';

const intel = process.platform === 'darwin' && process.arch === 'x64';
export const IOS_CLAY_PLATFORM = intel ? 'ios-sim-x64' : 'ios-sim-arm64';
export const IOS_CLAY_ARCH = intel ? 'x86_64' : 'arm64';
export const IOS_RUST_TARGET = intel ? 'x86_64-apple-ios' : 'aarch64-apple-ios-sim';
export const IOS_CLAY_LIBRARY = 'libLynxClayWindowless.dylib';
const root = fileURLToPath(new URL('../', import.meta.url));
const mobile = join(root, 'runtime/rust/clay-mobile');
export const IOS_CLAY_DIR = join(root, '.build/clay-mobile-sdk', IOS_CLAY_PLATFORM);
export const IOS_CLAY_WORK = join(root, '.build/clay-ios-src');
const out = intel ? 'out/UniKitIOSX64' : 'out/UniKitIOS';
const target = 'platform/darwin/ios/clay_windowless:lynx_clay_windowless';
const inputs = {
  shutdown: join(root, 'runtime/rust/clay/shutdown.patch'),
  patch: join(mobile, 'android.patch'),
  ios: join(mobile, 'ios-simulator.patch'),
  gn: join(mobile, 'ios-simulator.gn'),
  verifier: join(root, 'runtime/rust/clay/mobile-build/verify_abi.py'),
};
function gnArgs() {
  const gn = readFileSync(inputs.gn, 'utf8');
  return intel ? gn.replace('target_cpu = "arm64"', 'target_cpu = "x64"') : gn;
}

function fingerprint() {
  return {platform: IOS_CLAY_PLATFORM, release: CLAY_RELEASE, source: ANDROID_SOURCE, shutdown: CLAY_PATCH,
    patch: hash(inputs.patch), ios: hash(inputs.ios), gn: createHash('sha256').update(gnArgs()).digest('hex'), verifier: hash(inputs.verifier)};
}

const files = [IOS_CLAY_LIBRARY, 'icudtl.dat', 'UNIKIT-CHANGES'];
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const isFile = path => lstatSync(path, {throwIfNoEntry: false})?.isFile();
const isDirectory = path => lstatSync(path, {throwIfNoEntry: false})?.isDirectory();
const fix = 'run node src/clay-ios.mjs on macOS, or set UNIKIT_IOS_CLAY_OUT to a native out directory';
const handoff = 'docs/clay.md "iOS Simulator 실험 인계"';

function run(cwd, env, cmd, args, capture = false) {
  return execFileSync(cmd, args, {cwd, env, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit'});
}

function simulatorDylib(file) {
  const fd = openSync(file, 'r');
  let header, size = 0, commands;
  try {
    header = Buffer.alloc(32);
    if (readSync(fd, header, 0, 32, 0) !== 32 || header.readUInt32LE(0) !== 0xfeedfacf || header.readInt32LE(4) !== (intel ? 0x01000007 : 0x0100000c) || header.readUInt32LE(12) !== 6) return false;
    size = header.readUInt32LE(20);
    if (size > 16 * 1024 * 1024) return false;
    commands = Buffer.alloc(size);
    if (readSync(fd, commands, 0, size, 32) !== size) return false;
  } finally { closeSync(fd); }
  for (let at = 0; at + 8 <= size;) {
    const cmd = commands.readUInt32LE(at), cmdsize = commands.readUInt32LE(at + 4);
    if (cmdsize < 8 || at + cmdsize > size) return false;
    if (cmd === 0x32) return cmdsize >= 24 && commands.readUInt32LE(at + 8) === 7;
    at += cmdsize;
  }
  return false;
}

export function iosClaySDK(dir = IOS_CLAY_DIR) {
  const manifest = join(dir, 'clay-sdk.json');
  if (!isDirectory(dir) || !isFile(manifest)) throw new Error(`Missing iOS Clay SDK: ${dir}: ${fix}`);
  let info;
  try { info = JSON.parse(readFileSync(manifest, 'utf8')); } catch { throw new Error(`Invalid iOS Clay SDK manifest ${manifest}: ${fix}`); }
  const expected = fingerprint();
  const stale = Object.keys(expected).find(key => info[key] !== expected[key]);
  if (stale) throw new Error(`Invalid iOS Clay SDK: ${dir}: ${stale} is ${JSON.stringify(info[stale])}, expected ${JSON.stringify(expected[stale])}: ${fix}`);
  const paths = {};
  for (const name of files) {
    let path = dir;
    for (const part of name.split('/')) {
      path = join(path, part);
      if (lstatSync(path, {throwIfNoEntry: false})?.isSymbolicLink()) throw new Error(`Unexpected link in iOS Clay SDK: ${path}`);
    }
    if (!isFile(path) || statSync(path).size === 0 || hash(path) !== info.files?.[name]) throw new Error(`Invalid iOS Clay SDK: ${dir}: ${name} is missing or damaged: ${fix}`);
    paths[name] = path;
  }
  if (!simulatorDylib(paths[IOS_CLAY_LIBRARY])) throw new Error(`Invalid iOS Clay SDK: ${paths[IOS_CLAY_LIBRARY]} is not an ${IOS_CLAY_ARCH.toUpperCase()} IOSSIMULATOR dylib: ${fix}`);
  return {dir, platform: IOS_CLAY_PLATFORM, release: CLAY_RELEASE, source: ANDROID_SOURCE, library: paths[IOS_CLAY_LIBRARY], icu: paths['icudtl.dat'], sha256: info.files[IOS_CLAY_LIBRARY]};
}

export function verifyIOSABI(library, include, python = 'python3') {
  const result = spawnSync(python, [inputs.verifier, '--platform', IOS_CLAY_PLATFORM, '--library', library, '--include-dir', include], {encoding: 'utf8'});
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  if (result.error || result.status !== 0 || !result.stdout?.split('\n').some(line => line.startsWith(`PASS ${IOS_CLAY_PLATFORM}:`))) {
    throw new Error(`iOS Clay ABI verification failed for ${library}:\n${output || result.error?.message}`);
  }
  return output.split('\n').find(line => line.startsWith('PASS '));
}

function lifecycleProbe(stage, log) {
  const triple = IOS_RUST_TARGET;
  const sim = process.env.SIMULATOR_UDID;
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sim ?? '')) throw new Error('The iOS Clay lifecycle probe needs SIMULATOR_UDID of a booted simulator; otherwise omit --lifecycle');
  run(root, process.env, 'cargo', ['build', '--locked', '--manifest-path', join(root, 'runtime/rust/Cargo.toml'), '-p', 'unikit-clay-mobile', '--target', triple, '--example', 'lifecycle']);
  const example = join(process.env.CARGO_TARGET_DIR ?? join(root, 'runtime/rust/target'), triple, 'debug/examples/lifecycle');
  const output = run(root, {...process.env, SIMCTL_CHILD_UNIKIT_CLAY_TRACE: '1'}, 'xcrun', ['simctl', 'spawn', sim, example, stage], true);
  if (!output.includes('CLAY_LIFECYCLE_OK')) throw new Error(`iOS Clay lifecycle probe did not report CLAY_LIFECYCLE_OK:\n${output.trim()}`);
  log?.('lifecycle probe passed');
}

export function stageIOSClaySDK(from, {dir = IOS_CLAY_DIR, verify = verifyIOSABI, lifecycle = false, python = 'python3', log = () => {}} = {}) {
  from = resolve(from);
  dir = resolve(dir);
  if (process.platform !== 'darwin' && verify === verifyIOSABI) throw new Error(`Validating an iOS Clay library needs macOS (file, xcrun): ${fix}. Manual steps: ${handoff}`);
  const parts = {library: join(from, IOS_CLAY_LIBRARY), include: join(from, 'include'), icu: join(from, 'icudtl.dat')};
  for (const [name, path] of Object.entries(parts)) {
    if (!(name === 'include' ? isDirectory(path) : isFile(path))) {
      throw new Error(`Native iOS Clay build output lacks ${name}: ${path}. Expected a gn/ninja out directory holding ${IOS_CLAY_LIBRARY}, include/ and icudtl.dat: ${fix}`);
    }
  }
  mkdirSync(dirname(dir), {recursive: true});
  const stage = mkdtempSync(join(dirname(dir), '.ios-'));
  const previous = `${stage}-previous`;
  try {
    copyFileSync(parts.library, join(stage, IOS_CLAY_LIBRARY));
    chmodSync(join(stage, IOS_CLAY_LIBRARY), 0o755);
    copyFileSync(parts.icu, join(stage, 'icudtl.dat'));
    writeFileSync(join(stage, 'UNIKIT-CHANGES'), `UniKit modified Lynx ${ANDROID_SOURCE} for the iOS ${IOS_CLAY_ARCH.toUpperCase()} Simulator: Android windowless software rendering (android.patch), embedder shutdown order (shutdown.patch) and the iOS embedder layer (ios-simulator.patch). See runtime/rust/clay-mobile and runtime/rust/clay in the UniKit checkout.\n`, {flag: 'wx'});
    const info = {...fingerprint(),
      files: Object.fromEntries(files.map(name => [name, hash(join(stage, name))]))};
    writeFileSync(join(stage, 'clay-sdk.json'), JSON.stringify(info) + '\n', {flag: 'wx'});
    iosClaySDK(stage);
    log(verify(join(stage, IOS_CLAY_LIBRARY), parts.include, python));
    if (lifecycle) lifecycleProbe(stage, log);
    const old = lstatSync(dir, {throwIfNoEntry: false});
    if (old) {
      if (!old.isDirectory() || !isFile(join(dir, 'clay-sdk.json'))) throw new Error(`Refusing to overwrite unmanaged directory: ${dir}`);
      renameSync(dir, previous);
    }
    try { renameSync(stage, dir); }
    catch (error) { if (old) renameSync(previous, dir); throw error; }
    if (old) rmSync(previous, {recursive: true, force: true});
    return {...iosClaySDK(dir), status: old ? 'replaced' : 'installed'};
  } finally { rmSync(stage, {recursive: true, force: true}); }
}

function patchIOS(src, env) {
  const git = args => spawnSync('git', args, {cwd: src, env, encoding: 'utf8'});
  if (git(['apply', '--reverse', '--check', inputs.ios]).status === 0) return;
  patchAndroid(src, env, inputs.shutdown);
  const check = git(['apply', '--check', inputs.ios]);
  if (check.status !== 0) throw new Error(`Cannot apply ios-simulator.patch in ${src}: ${(check.stderr ?? check.error?.message ?? '').trim()}; choose a fresh --work-dir`);
  run(src, env, 'git', ['apply', inputs.ios]);
}

function buildFromSource({dir, work, jobs, python, lifecycle, verify, log}) {
  work = resolve(work);
  const count = jobs === undefined ? Math.min(availableParallelism(), 10) : Number(jobs);
  if (!Number.isInteger(count) || count < 1 || count > 128) throw new Error('Expected --jobs 1..128');
  const env = {...process.env, HOME: join(work, 'home'), GIT_TERMINAL_PROMPT: '0'};
  mkdirSync(env.HOME, {recursive: true});
  const src = prepareMobileSource(work, env, python);
  patchIOS(src, env);
  mkdirSync(join(src, out), {recursive: true});
  const args = join(src, out, 'args.gn'), gn = gnArgs();
  if (!existsSync(args)) writeFileSync(args, gn, {flag: 'wx'});
  if (!isFile(args) || readFileSync(args, 'utf8') !== gn) throw new Error(`Unexpected GN arguments in ${args}; choose a fresh --work-dir`);
  const tool = (name, ...rest) => run(src, env, 'bash', ['tools/env.sh', '--', `buildtools/${name}/${name}`, ...rest]);
  tool('gn', 'gen', out, `--root-target=//${target}`);
  tool('ninja', '-j', String(count), '-C', out, 'lynx_clay_windowless');
  copyFileSync(join(src, 'third_party/icu/flutter/icudtl.dat'), join(src, out, 'icudtl.dat'));
  return stageIOSClaySDK(join(src, out), {dir, verify, lifecycle, python, log});
}

export function ensureIOSClaySDK({from = process.env.UNIKIT_IOS_CLAY_OUT, dir = IOS_CLAY_DIR, work = IOS_CLAY_WORK, jobs, python = 'python3',
  lifecycle = process.env.UNIKIT_IOS_CLAY_LIFECYCLE === '1', verify = verifyIOSABI, log = line => console.error(`clay-ios: ${line}`)} = {}) {
  const lock = join(dirname(dir), 'ios-setup.sqlite');
  if (from) return withSetupLock(lock, () => stageIOSClaySDK(from, {dir, verify, lifecycle, python, log}));
  let sdk;
  try { sdk = iosClaySDK(dir); } catch (error) { log(error.message); }
  if (sdk) {
    if (lifecycle) lifecycleProbe(dir, log);
    return sdk;
  }
  if (process.platform !== 'darwin') throw new Error(`iOS Clay needs a macOS build host with Xcode: ${fix}. Manual steps: ${handoff}`);
  return withSetupLock(lock, () => buildFromSource({dir, work, jobs, python, lifecycle, verify, log}));
}

function main(argv) {
  const {values} = parseArgs({args: argv, options: {help: {type: 'boolean', short: 'h'}, check: {type: 'boolean'}, 'from-build': {type: 'string'},
    'work-dir': {type: 'string'}, jobs: {type: 'string'}, python: {type: 'string'}, lifecycle: {type: 'boolean'}, dir: {type: 'string'}}});
  if (values.help) return console.log(`Install the Lynx ${CLAY_RELEASE} Clay windowless library for the iOS ${IOS_CLAY_ARCH.toUpperCase()} Simulator.
${usage}
Builds the pinned mobile Lynx source on macOS (Xcode) inside --work-dir (default .build/clay-ios-src), verifies the staged ABI with runtime/rust/clay/mobile-build/verify_abi.py and installs to DIR (default .build/clay-mobile-sdk/${IOS_CLAY_PLATFORM}).
--from-build OUT_DIR (or UNIKIT_IOS_CLAY_OUT) verifies and stages an existing gn/ninja out directory holding ${IOS_CLAY_LIBRARY}, include/ and icudtl.dat instead of building.
--lifecycle also runs the lifecycle example on SIMULATOR_UDID before installing.
--check only validates the SDK in DIR and prints {library, icu, dir, platform, release, source, sha256, status} as JSON.`);
  if (values.check && (values['from-build'] || values['work-dir'] || values.jobs || values.python || values.lifecycle)) throw new Error(usage);
  if (values.check) return console.log(JSON.stringify({...iosClaySDK(values.dir ? resolve(values.dir) : IOS_CLAY_DIR), status: 'present'}));
  console.log(JSON.stringify(ensureIOSClaySDK({from: values['from-build'], dir: values.dir && resolve(values.dir), work: values['work-dir'], jobs: values.jobs, python: values.python, lifecycle: values.lifecycle})));
}

const usage = 'clay-ios [--check] [--dir DIR] [--from-build OUT_DIR] [--work-dir DIR] [--jobs N] [--python PYTHON] [--lifecycle]';

const self = fileURLToPath(import.meta.url);
const direct = process.argv[1] && resolve(process.argv[1]).toLowerCase() === self.toLowerCase();
if (direct) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(`clay-ios: ${error.code?.startsWith('ERR_PARSE_ARGS_') ? usage : error.message}`); process.exitCode = 1; }
}
