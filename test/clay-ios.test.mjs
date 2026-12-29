import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {ANDROID_SOURCE} from '../src/clay-android.mjs';
import {CLAY_PATCH, CLAY_RELEASE} from '../src/clay-sdk.mjs';
import {IOS_CLAY_ARCH, IOS_CLAY_LIBRARY, IOS_CLAY_PLATFORM, ensureIOSClaySDK, iosClaySDK, stageIOSClaySDK} from '../src/clay-ios.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const cli = fileURLToPath(new URL('../src/clay-ios.mjs', import.meta.url));
const build = fileURLToPath(new URL('../runtime/rust/ios/build.sh', import.meta.url));
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const inputs = {
  shutdown: join(root, 'runtime/rust/clay/shutdown.patch'), patch: join(root, 'runtime/rust/clay-mobile/android.patch'),
  ios: join(root, 'runtime/rust/clay-mobile/ios-simulator.patch'), gn: join(root, 'runtime/rust/clay-mobile/ios-simulator.gn'),
  verifier: join(root, 'runtime/rust/clay/mobile-build/verify_abi.py'),
};
const intel = IOS_CLAY_ARCH === 'x86_64';
const gn = readFileSync(inputs.gn, 'utf8').replace('target_cpu = "arm64"', `target_cpu = "${intel ? 'x64' : 'arm64'}"`);
const expected = {platform: IOS_CLAY_PLATFORM, release: CLAY_RELEASE, source: ANDROID_SOURCE, shutdown: CLAY_PATCH,
  patch: hash(inputs.patch), ios: hash(inputs.ios), gn: createHash('sha256').update(gn).digest('hex'), verifier: hash(inputs.verifier)};

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'unikit-ios-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function macho({magic = 0xfeedfacf, cpu = intel ? 0x01000007 : 0x0100000c, type = 6, platform = 7, cmd = 0x32} = {}) {
  const commands = Buffer.alloc(24);
  commands.writeUInt32LE(cmd, 0);
  commands.writeUInt32LE(24, 4);
  commands.writeUInt32LE(platform, 8);
  const header = Buffer.alloc(32);
  header.writeUInt32LE(magic, 0);
  header.writeInt32LE(cpu, 4);
  header.writeUInt32LE(type, 12);
  header.writeUInt32LE(1, 16);
  header.writeUInt32LE(24, 20);
  return Buffer.concat([header, commands]);
}

function native(dir, dylib = macho()) {
  mkdirSync(join(dir, 'include/capi'), {recursive: true});
  writeFileSync(join(dir, 'include/capi/lynx_log_capi.h'), 'typedef int lynx_log_level_t;\n');
  writeFileSync(join(dir, IOS_CLAY_LIBRARY), dylib);
  writeFileSync(join(dir, 'icudtl.dat'), 'icu');
  return dir;
}

function fakeSDK(dir, dylib = macho()) {
  mkdirSync(dir, {recursive: true});
  writeFileSync(join(dir, IOS_CLAY_LIBRARY), dylib.bytes ?? dylib);
  writeFileSync(join(dir, 'icudtl.dat'), 'icu');
  writeFileSync(join(dir, 'UNIKIT-CHANGES'), 'UniKit modified Lynx.\n');
  const files = Object.fromEntries([IOS_CLAY_LIBRARY, 'icudtl.dat', 'UNIKIT-CHANGES'].map(name => [name, hash(join(dir, name))]));
  writeFileSync(join(dir, 'clay-sdk.json'), JSON.stringify({...expected, files}) + '\n');
  return dir;
}

const accept = () => {};
const log = () => {};

test('iosClaySDK refuses missing, stale, damaged, linked and wrong-platform SDKs', {skip: process.platform === 'win32'}, t => {
  const dir = temp(t);
  assert.throws(() => iosClaySDK(join(dir, 'missing')), /Missing iOS Clay SDK.*node src\/clay-ios\.mjs/);
  const sdk = fakeSDK(join(dir, 'sdk'));
  assert.equal(iosClaySDK(sdk).sha256, hash(join(sdk, IOS_CLAY_LIBRARY)));
  assert.equal(iosClaySDK(sdk).platform, intel ? 'ios-sim-x64' : 'ios-sim-arm64');
  const manifest = join(sdk, 'clay-sdk.json');
  const info = JSON.parse(readFileSync(manifest, 'utf8'));
  for (const key of ['platform', 'release', 'source', 'shutdown', 'patch', 'ios', 'gn', 'verifier']) {
    writeFileSync(manifest, JSON.stringify({...info, [key]: 'stale'}));
    assert.throws(() => iosClaySDK(sdk), new RegExp(`Invalid iOS Clay SDK: .*${key} is "stale"`), key);
  }
  writeFileSync(manifest, JSON.stringify(info));
  for (const name of [IOS_CLAY_LIBRARY, 'icudtl.dat', 'UNIKIT-CHANGES']) {
    const original = readFileSync(join(sdk, name));
    writeFileSync(join(sdk, name), 'damaged');
    assert.throws(() => iosClaySDK(sdk), /Invalid iOS Clay SDK: .* is missing or damaged/, name);
    writeFileSync(join(sdk, name), '');
    assert.throws(() => iosClaySDK(sdk), /missing or damaged/, `${name} empty`);
    writeFileSync(join(sdk, name), original);
  }
  writeFileSync(manifest, JSON.stringify({...info, files: {...info.files, 'icudtl.dat': 'stale'}}));
  assert.throws(() => iosClaySDK(sdk), /icudtl\.dat is missing or damaged/);
  writeFileSync(manifest, JSON.stringify(info));
  const linked = join(dir, 'linked');
  mkdirSync(linked);
  writeFileSync(join(linked, 'clay-sdk.json'), JSON.stringify(info));
  for (const name of ['icudtl.dat', 'UNIKIT-CHANGES']) symlinkSync(join(sdk, name), join(linked, name));
  symlinkSync(join(sdk, IOS_CLAY_LIBRARY), join(linked, IOS_CLAY_LIBRARY));
  assert.throws(() => iosClaySDK(linked), /Unexpected link in iOS Clay SDK/);
  assert.throws(() => iosClaySDK(join(sdk, IOS_CLAY_LIBRARY)), /Missing iOS Clay SDK/);
  writeFileSync(manifest, '{');
  assert.throws(() => iosClaySDK(sdk), /Invalid iOS Clay SDK manifest/);
  writeFileSync(manifest, JSON.stringify(info));
  for (const [label, bytes] of [
    ['wrong architecture', macho({cpu: intel ? 0x0100000c : 0x01000007})], ['macOS', macho({platform: 1})], ['iOS device', macho({platform: 2})],
    ['executable', macho({type: 2})], ['fat', macho({magic: 0xcafebabe})], ['truncated', macho().subarray(0, 40)],
    ['without LC_BUILD_VERSION', macho({cmd: 0x2})], ['oversized command', macho({cmd: 0x32}).subarray(0, 48)],
  ]) {
    const other = fakeSDK(join(dir, label.replaceAll(' ', '-')), bytes);
    assert.throws(() => iosClaySDK(other), /is not an (ARM64|X86_64) IOSSIMULATOR dylib/, label);
  }
});

test('stageIOSClaySDK verifies the staged copy before an atomic install and keeps the previous SDK on failure', {skip: process.platform === 'win32'}, t => {
  const dir = temp(t);
  const out = native(join(dir, 'out'));
  const dest = join(dir, 'sdk');
  const seen = [];
  const verify = (library, include) => { seen.push([library, include]); assert.equal(hash(library), hash(join(out, IOS_CLAY_LIBRARY))); };
  const staged = stageIOSClaySDK(out, {dir: dest, verify, log});
  assert.equal(staged.status, 'installed');
  assert.equal(iosClaySDK(dest).library, join(dest, IOS_CLAY_LIBRARY));
  assert.equal(statSync(join(dest, IOS_CLAY_LIBRARY)).mode & 0o777, 0o755);
  assert.match(readFileSync(join(dest, 'UNIKIT-CHANGES'), 'utf8'), new RegExp(`modified Lynx ${ANDROID_SOURCE}`));
  assert.deepEqual(readdirSync(dir).sort(), ['out', 'sdk']);
  assert.equal(seen.length, 1);
  assert.equal(dirname(dirname(seen[0][0])), dirname(dest));
  assert.match(dirname(seen[0][0]), /\/\.ios-[A-Za-z0-9]{6}$/);
  assert.notEqual(seen[0][0], join(dest, IOS_CLAY_LIBRARY), 'the staged copy is verified before it is installed');
  assert.equal(seen[0][1], join(out, 'include'));

  native(join(dir, 'device'), macho({platform: 2}));
  let rejected = 0;
  assert.throws(() => stageIOSClaySDK(join(dir, 'device'), {dir: dest, verify: () => { rejected++; }, log}), /is not an (ARM64|X86_64) IOSSIMULATOR dylib/);
  assert.equal(rejected, 0, 'a device library never reaches the ABI verifier');
  assert.equal(iosClaySDK(dest).sha256, hash(join(out, IOS_CLAY_LIBRARY)));

  native(join(dir, 'out2'), macho());
  writeFileSync(join(dir, 'out2/icudtl.dat'), 'icu2');
  const failing = () => { throw new Error('verifier rejected'); };
  assert.throws(() => stageIOSClaySDK(join(dir, 'out2'), {dir: dest, verify: failing}), /verifier rejected/);
  assert.equal(iosClaySDK(dest).sha256, hash(join(out, IOS_CLAY_LIBRARY)));
  assert.deepEqual(readdirSync(dir).sort(), ['device', 'out', 'out2', 'sdk']);

  const replaced = stageIOSClaySDK(join(dir, 'out2'), {dir: dest, verify, log});
  assert.equal(replaced.status, 'replaced');
  assert.equal(readFileSync(iosClaySDK(dest).icu, 'utf8'), 'icu2');
  assert.deepEqual(readdirSync(dir).sort(), ['device', 'out', 'out2', 'sdk']);

  const unmanaged = join(dir, 'unmanaged');
  mkdirSync(unmanaged);
  writeFileSync(join(unmanaged, 'keep'), '');
  assert.throws(() => stageIOSClaySDK(out, {dir: unmanaged, verify}), /Refusing to overwrite unmanaged directory/);
  assert.deepEqual(readdirSync(unmanaged), ['keep']);
  writeFileSync(join(unmanaged, IOS_CLAY_LIBRARY), 'not a mach-o');
  assert.throws(() => stageIOSClaySDK(out, {dir: unmanaged, verify}), /Refusing to overwrite unmanaged directory/);
});

test('stageIOSClaySDK refuses incomplete native build output', t => {
  const dir = temp(t);
  assert.throws(() => stageIOSClaySDK(join(dir, 'nowhere'), {dir: join(dir, 'sdk'), verify: accept}), /lacks library: .*Expected a gn\/ninja out directory/);
  const out = native(dir);
  rmSync(join(out, 'include'), {recursive: true});
  assert.throws(() => stageIOSClaySDK(out, {dir: join(dir, 'sdk'), verify: accept}), /lacks include: /);
  writeFileSync(join(out, 'include'), 'file');
  assert.throws(() => stageIOSClaySDK(out, {dir: join(dir, 'sdk'), verify: accept}), /lacks include: /);
  rmSync(join(out, 'include'));
  mkdirSync(join(out, 'include'));
  rmSync(join(out, 'icudtl.dat'));
  assert.throws(() => stageIOSClaySDK(out, {dir: join(dir, 'sdk'), verify: accept}), /lacks icu: /);
});

test('ensureIOSClaySDK stages a native build output, reuses a valid SDK and fails honestly elsewhere', t => {
  const dir = temp(t);
  const dest = join(dir, 'sdk');
  const out = native(join(dir, 'UniKitIOS'));
  let calls = 0;
  const verify = () => { calls++; };
  const staged = ensureIOSClaySDK({from: out, dir: dest, verify, log});
  assert.equal(staged.status, 'installed');
  assert.equal(calls, 1);
  assert.equal(ensureIOSClaySDK({dir: dest, verify, log}).library, join(dest, IOS_CLAY_LIBRARY));
  const lifecycle = spawnSync(process.execPath, [cli, '--dir', dest, '--lifecycle'], {
    env: {...process.env, SIMULATOR_UDID: '', UNIKIT_IOS_CLAY_OUT: ''}, encoding: 'utf8',
  });
  assert.equal(lifecycle.status, 1);
  assert.match(lifecycle.stderr, /needs SIMULATOR_UDID/);
  assert.equal(calls, 1);
  assert.equal(ensureIOSClaySDK({from: out, dir: dest, verify, log}).status, 'replaced');
  assert.equal(calls, 2);

  if (process.platform !== 'darwin') {
    assert.throws(() => ensureIOSClaySDK({dir: join(dir, 'other'), verify, log}), /iOS Clay needs a macOS build host with Xcode.*UNIKIT_IOS_CLAY_OUT.*docs\/clay\.md/);
    assert.throws(() => stageIOSClaySDK(out, {dir: join(dir, 'other')}), /needs macOS \(file, xcrun\)/);
    assert.throws(() => ensureIOSClaySDK({dir: join(dir, 'other'), verify, jobs: '0', work: join(dir, 'work')}), /macOS build host/);
  }

  const previous = process.env.UNIKIT_IOS_CLAY_OUT;
  process.env.UNIKIT_IOS_CLAY_OUT = out;
  t.after(() => { if (previous === undefined) delete process.env.UNIKIT_IOS_CLAY_OUT; else process.env.UNIKIT_IOS_CLAY_OUT = previous; });
  assert.equal(ensureIOSClaySDK({dir: dest, verify, log}).status, 'replaced');
  assert.equal(calls, 3);
});

test('iOS setup holds an exclusive writer lock through staged ABI verification', t => {
  const dir = temp(t);
  const {DatabaseSync} = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(join(dir, 'ios-setup.sqlite'));
  try {
    const verify = () => assert.throws(() => db.exec('BEGIN IMMEDIATE'), /locked/);
    ensureIOSClaySDK({from: native(join(dir, 'out')), dir: join(dir, 'sdk'), verify, log});
    db.exec('BEGIN IMMEDIATE; ROLLBACK');
  } finally { db.close(); }
});

test('clay-ios CLI reports usage errors, validates with --check and refuses unverified staging', t => {
  const dir = temp(t);
  const run = args => spawnSync(process.execPath, [cli, ...args], {encoding: 'utf8'});
  const help = run(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--from-build OUT_DIR \(or UNIKIT_IOS_CLAY_OUT\)/);
  const mixed = run(['--check', '--jobs', '2']);
  assert.equal(mixed.status, 1);
  assert.match(mixed.stderr, /^clay-ios: clay-ios \[--check\]/m);
  const missing = run(['--check', '--dir', join(dir, 'missing')]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Missing iOS Clay SDK/);
  const checked = run(['--check', '--dir', fakeSDK(join(dir, 'sdk'))]);
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(JSON.parse(checked.stdout).status, 'present');
  assert.equal(JSON.parse(checked.stdout).platform, IOS_CLAY_PLATFORM);
  const staged = run(['--from-build', native(join(dir, 'UniKitIOS')), '--dir', join(dir, 'staged')]);
  assert.equal(staged.status, 1);
  assert.match(staged.stderr, process.platform === 'darwin' ? /^clay-ios: iOS Clay ABI verification failed/m : /^clay-ios: Validating an iOS Clay library needs macOS/m);
  assert.deepEqual(readdirSync(dir).sort(), ['UniKitIOS', 'ios-setup.sqlite', 'sdk']);
});

test('runtime/rust/ios/build.sh packages and signs the nested Clay library only when clay.enabled is present', {skip: process.platform === 'win32'}, t => {
  const dir = temp(t);
  assert.equal(spawnSync('bash', ['-n', build]).status, 0);
  const usage = spawnSync('bash', [build, dir], {encoding: 'utf8'});
  assert.equal(usage.status, 2);
  const missingInput = spawnSync('bash', [build, join(dir, 'nowhere'), join(dir, 'x.app'), 'dev.unikit.app'], {encoding: 'utf8'});
  assert.equal(missingInput.status, 1);
  assert.match(missingInput.stderr, /INPUT_DIR does not exist/);

  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const calls = join(dir, 'calls.log');
  writeFileSync(join(bin, 'cargo'), `#!/bin/bash
echo "cargo $*" >> ${calls}
while (( $# )); do [[ $1 == --target ]] && target=$2; shift; done
mkdir -p "$CARGO_TARGET_DIR/$target/debug"
printf 'staticlib' > "$CARGO_TARGET_DIR/$target/debug/libunikit_ios_host.a"
`, {mode: 0o755});
  writeFileSync(join(bin, 'xcrun'), `#!/bin/bash
echo "xcrun $*" >> ${calls}
[[ $1 == --sdk ]] && shift 2
tool=$1; shift
if [[ $tool == swiftc ]]; then
  while (( $# )); do [[ $1 == -o ]] && out=$2; shift; done
  printf 'executable' > "$out"
fi
`, {mode: 0o755});
  writeFileSync(join(bin, 'codesign'), `#!/bin/bash
echo "codesign $*" >> ${calls}
`, {mode: 0o755});
  const input = join(dir, 'input');
  mkdirSync(input);
  writeFileSync(join(input, 'bridge.js'), '');
  writeFileSync(join(input, 'app.bundle.js'), '');
  const env = {...process.env, PATH: `${bin}:${process.env.PATH}`, UNIKIT_IOS_TARGET_DIR: join(dir, 'cargo')};
  const logs = () => existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [];
  const buildApp = (name, extra = {}) => {
    rmSync(calls, {force: true});
    return spawnSync('bash', [build, input, join(dir, `${name}.app`), 'dev.unikit.app'], {encoding: 'utf8', env: {...env, ...extra}});
  };

  const rust = buildApp('rust');
  assert.equal(rust.status, 0, rust.stderr);
  assert.deepEqual(readdirSync(join(dir, 'rust.app')).sort(), ['Info.plist', 'UniKitHost', 'app.bundle.js', 'bridge.js']);
  const rustCalls = logs();
  assert.ok(rustCalls[0].endsWith(` --target ${process.arch === 'x64' ? 'x86_64-apple-ios' : 'aarch64-apple-ios-sim'}`));
  assert.deepEqual(rustCalls.filter(line => line.startsWith('codesign --force')), ['codesign --force --sign - ' + join(dir, 'rust.app')]);

  writeFileSync(join(input, 'clay.enabled'), '');
  const absent = buildApp('absent', {UNIKIT_IOS_CLAY_SDK: join(dir, 'no-sdk')});
  assert.equal(absent.status, 1);
  assert.match(absent.stderr, /error: missing .*\/no-sdk\/libLynxClayWindowless\.dylib: run node src\/clay-ios\.mjs/);
  assert.equal(logs().length, 0);
  const garbage = join(dir, 'garbage');
  mkdirSync(garbage);
  for (const name of ['icudtl.dat', 'clay-sdk.json', 'UNIKIT-CHANGES']) writeFileSync(join(garbage, name), 'x');
  writeFileSync(join(garbage, IOS_CLAY_LIBRARY), 'not mach-o');
  const wrong = buildApp('wrong', {UNIKIT_IOS_CLAY_SDK: garbage});
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /is not a 64-bit Mach-O library/);
  assert.equal(logs().length, 0);

  const sdk = fakeSDK(join(dir, 'sdk'));
  chmodSync(join(sdk, IOS_CLAY_LIBRARY), 0o644);
  const clay = buildApp('clay', {UNIKIT_IOS_CLAY_SDK: sdk});
  assert.equal(clay.status, 0, clay.stderr);
  const app = join(dir, 'clay.app');
  const walk = (at, base = at) => readdirSync(at, {withFileTypes: true}).flatMap(entry => {
    const path = join(at, entry.name);
    return entry.isDirectory() ? walk(path, base) : [path.slice(base.length + 1)];
  }).sort();
  assert.deepEqual(walk(app), ['Frameworks/libLynxClayWindowless.dylib', 'Info.plist', 'UniKitHost', 'app.bundle.js', 'bridge.js',
    'clay/CLAY-LICENSE', 'clay/CLAY-LICENSE.flutter', 'clay/LYNX-LICENSE', 'clay/LYNX-NOTICE', 'clay/UNIKIT-CHANGES', 'clay/icudtl.dat']);
  assert.equal(readFileSync(join(app, 'Frameworks', IOS_CLAY_LIBRARY), 'hex'), macho().toString('hex'));
  assert.equal(readFileSync(join(app, 'clay/icudtl.dat'), 'utf8'), 'icu');
  const clayCalls = logs();
  assert.match(clayCalls[0], /^cargo build --locked --manifest-path .* --target aarch64-apple-ios-sim --no-default-features --features clay$/);
  const signed = clayCalls.map((line, index) => [line, index]).filter(([line]) => line.startsWith('codesign'));
  const dylib = `codesign --force --sign - ${app}/Frameworks/${IOS_CLAY_LIBRARY}`;
  const bundle = `codesign --force --sign - ${app}`;
  assert.deepEqual(signed.map(([line]) => line), [dylib, `codesign --verify ${app}/Frameworks/${IOS_CLAY_LIBRARY}`, bundle, `codesign --verify ${app}`]);
  assert.ok(signed[0][1] < signed[2][1], 'library is signed before the bundle');
  assert.equal(statSync(join(app, 'Frameworks', IOS_CLAY_LIBRARY)).mode & 0o777, 0o755);
  assert.equal(clay.stdout.trim(), app);
});
