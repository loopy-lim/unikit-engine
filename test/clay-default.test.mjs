import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CLAY_PLATFORMS, CLAY_RELEASE } from '../src/clay-sdk.mjs';
import { clayCheckout, clayHosts, resolveRoute } from '../src/engine-defaults.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const engine = join(repo, 'bin/unikit-engine.mjs');
const system = process.platform;
const native = system === 'darwin' ? 'macos' : system === 'win32' ? 'windows' : 'linux';
const legacyFlags = ['target', 'url', 'listen-urls', 'allow-notifications', 'windows', 'inspect', 'aot', 'sign-key', 'version', 'update-key', 'update', 'module'];
const missingClay = `unikit-engine: Missing Clay host: run npm run clay:${system === 'linux' ? 'hermes' : 'build'} in the UniKit source checkout\n`;
const id = ['--id', 'dev.example.app'];
const eligible = clayHosts.has(`${system}-${process.arch}`);

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'unikit-route-app-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, content) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); };
  write(join(root, 'package.json'), JSON.stringify({ name: 'sample', main: 'index' }));
  write(join(root, 'index.js'), '');
  for (const [name, version] of [['react', '19.3.0'], ['react-native', '0.89.1'], ['metro', '0.88.2'], ['@react-native/metro-config', '0.89.1']]) {
    write(join(root, 'node_modules', name, 'package.json'), JSON.stringify({ name, version }));
  }
  write(join(root, 'node_modules', 'react-native', 'setup-env.js'), '');
  return realpathSync(root);
}

function checkout(t, { prebuilt } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'unikit-route-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of ['bin', 'src']) cpSync(join(repo, file), join(dir, file), { recursive: true });
  if (prebuilt) {
    mkdirSync(join(dir, 'prebuilt', 'MacOS'), { recursive: true });
    writeFileSync(join(dir, 'prebuilt', 'runtime.json'), JSON.stringify({ engine: 'hermes-rustra', arch: process.arch, minimum: '10.0' }));
    writeFileSync(join(dir, 'prebuilt', 'MacOS', 'rn-host'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  }
  const cli = join(dir, 'bin/unikit-engine.mjs');
  const env = { ...process.env, XDG_CACHE_HOME: join(dir, 'cache'), XDG_DATA_HOME: join(dir, 'data') };
  const run = (args, options = {}) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 20000, ...options, env: { ...env, ...options.env } });
  return { dir: realpathSync(dir), run };
}

test('the Clay default covers exactly the pinned SDK platforms', () => {
  assert.deepEqual([...clayHosts].sort(), Object.keys(CLAY_PLATFORMS).sort());
});

test('without --engine, the source checkout selects Clay on supported desktop and mobile build hosts', () => {
  const route = change => resolveRoute({ engine: undefined, command: 'dev', values: {}, requested: 'macos', host: 'macos', arch: 'arm64', env: {}, checkout: true, ...change });
  for (const [change, expected] of [
    [{}, 'clay'], [{ arch: 'x64' }, 'clay'],
    ...['doctor', 'build', 'run', 'package'].map(command => [{ command }, 'clay']),
    [{ checkout: false }, 'legacy'],
    [{ requested: 'linux', host: 'linux', arch: 'x64' }, 'clay'],
    [{ requested: 'linux', host: 'linux', arch: 'arm64' }, 'legacy'],
    [{ requested: 'windows', host: 'windows', arch: 'x64' }, 'clay'],
    [{ requested: 'windows', host: 'windows', arch: 'arm64' }, 'rust'],
    [{ requested: 'windows', host: 'windows', arch: 'x64', checkout: false }, 'rust'],
    [{ requested: 'windows' }, 'rust'],
    [{ requested: 'ios' }, 'clay'], [{ requested: 'ios', arch: 'x64' }, 'clay'],
    [{ requested: 'ios', checkout: false }, 'rust'], [{ requested: 'android' }, 'clay'],
    [{ requested: 'android', checkout: false }, 'rust'], [{ requested: 'android', host: 'windows', arch: 'x64' }, 'rust'],
    [{ requested: 'android', host: 'linux', arch: 'x64' }, 'clay'], [{ requested: 'android', host: 'linux', arch: 'arm64' }, 'rust'],
    [{ requested: 'linux' }, 'legacy'], [{ requested: 'unknown' }, 'legacy'],
    ...['patch', 'link'].map(command => [{ command }, 'legacy']),
    ...legacyFlags.map(flag => [{ values: { [flag]: flag === 'aot' ? true: ['x'] } }, 'legacy']),
    [{ values: { id: ['dev.example.app'], output: ['out'], entry: 'index', app: 'Sample', platform: ['macos'] } }, 'clay'],
    [{ env: { UNIKIT_DESKTOP_HOST: '/host' } }, 'clay'],
    [{ env: { UNIKIT_DESKTOP_HOST: '/host' }, requested: 'linux', host: 'linux', arch: 'x64' }, 'legacy'],
    [{ env: { UNIKIT_DESKTOP_HOST: '' }, requested: 'linux', host: 'linux', arch: 'x64' }, 'clay'],
  ]) assert.equal(route(change), expected, JSON.stringify(change));
});

test('explicit engines keep their routes and --engine legacy restores the previous default', () => {
  const route = (engine, change) => resolveRoute({ engine, command: 'dev', values: {}, requested: 'macos', host: 'macos', arch: 'arm64', env: {}, checkout: true, ...change });
  for (const requested of ['macos', 'linux', 'windows', 'ios', 'android']) {
    assert.equal(route('clay', { requested, host: requested }), 'clay', requested);
    assert.equal(route('rust', { requested, host: requested }), 'rust', requested);
    assert.equal(route('legacy', { requested, host: requested }), ['windows', 'ios', 'android'].includes(requested) ? 'rust' : 'legacy', requested);
  }
  for (const name of ['bun', 'jsc', 'hermes', 'hermes-rustra', 'unknown']) assert.equal(route(name), 'legacy', name);
  assert.equal(route('clay', { command: 'patch', values: { aot: true, update: 'https://example.org' } }), 'clay');
  assert.equal(route('rust', { command: 'link', values: { url: ['app://x'] }, requested: 'linux', host: 'linux' }), 'rust');
  assert.equal(route('legacy', { command: 'patch', values: { 'sign-key': 'key.pem' } }), 'legacy');
});

test('the source checkout routes plain commands to Clay and never falls back when it is not built', { skip: !eligible }, t => {
  const app = fixture(t);
  const { dir, run } = checkout(t);
  assert.deepEqual([clayCheckout(dir), clayCheckout(repo)], [true, true]);
  for (const [args, error] of [
    [['doctor', app], missingClay], [['doctor', '--platform', native, app], missingClay], [['run', app], 'unikit-engine: No Clay build: run build first or pass --output\n'],
    [['doctor', app, '--engine', 'rust'], 'unikit-engine: Missing Rust desktop host: run npm run rust:build in the UniKit source checkout\n'],
    [['doctor', app, '--platform', 'ios'], system === 'darwin'
      ? `unikit-engine: Missing iOS Clay SDK: ${join(dir, `.build/clay-mobile-sdk/ios-sim-${process.arch}`)}: run node src/clay-ios.mjs on macOS, or set UNIKIT_IOS_CLAY_OUT to a native out directory\n`
      : 'unikit-engine: iOS Simulator requires macOS\n'],
    [['doctor', app, '--platform', 'ios', '--engine', 'legacy'], system === 'darwin' ? 'unikit-engine: Missing mobile build tools\n' : 'unikit-engine: iOS Simulator requires macOS\n'],
    [['doctor', app, '--platform', 'android'], system === 'win32' ? 'unikit-engine: Missing mobile build tools\n' : 'unikit-engine: Missing Android Clay SDK: run npm run clay:android\n'],
    [['doctor', app, '--platform', 'android', '--engine', 'rust'], 'unikit-engine: Missing mobile build tools\n'],
    [['doctor', app, '--engine', 'clay', '--url', 'x'], 'unikit-engine: Clay: doctor|dev|build|run|package; package requires --id ID --output PATH\n'],
  ]) {
    const result = run(args);
    assert.deepEqual([result.status, result.stdout, result.stderr], [1, '', error], args.join(' '));
  }
  for (const args of [['build', app], ['package', app, ...id, '--output', join(app, 'out')]]) {
    const result = run(args);
    assert.match(result.stderr, /^unikit-engine: Cannot find module 'metro'\n/, `${args[0]} reaches the Metro bundle before any host`);
  }
  assert.ok(!existsSync(join(app, 'out')));
});

test('macOS: dev and run require a dedicated simulator before preparing the SDK or building', {skip: system !== 'darwin'}, t => {
  const app = fixture(t);
  mkdirSync(join(app, 'ios'));
  writeFileSync(join(app, 'ios/Podfile'), '');
  const {run} = checkout(t);
  for (const [command, udid] of [['dev', ''], ['dev', 'booted'], ['run', '-'.repeat(36)]]) {
    const result = run([command, app, '--platform', 'ios'], {env: {SIMULATOR_UDID: udid}});
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^unikit-engine: Set SIMULATOR_UDID/);
  }
});

test('macOS: --engine legacy, the macOS engines and legacy-only commands keep the previous path', { skip: system !== 'darwin' }, t => {
  const app = fixture(t);
  const { run } = checkout(t);
  const hermes = 'unikit-engine: Missing Hermes host: run bash runtime/portable/setup-hermes.sh\n';
  const host = 'unikit-engine: Missing macOS host: run bash runtime/portable/build-macos.sh\n';
  const build = `unikit-engine: Expected a UniKit build at ${app}/dist/sample.app\n`;
  const usage = /^unikit-engine: unikit-engine <doctor\|build\|run\|dev\|package\|patch> \[project\] .*--engine clay\|rust\|legacy.*--engine bun\|jsc\|hermes\|hermes-rustra/ms;
  for (const [args, error] of [
    [['doctor', app, '--engine', 'legacy'], hermes], [['doctor', app, '--engine', 'hermes-rustra'], hermes],
    [['doctor', app, '--engine', 'hermes-rustra', '--platform', 'macos'], hermes], [['doctor', app, '--engine', 'bun'], host],
    [['patch', app, '--version', '1', '--sign-key', join(app, 'key.pem')], build], [['run', app, '--update', 'https://example.org/app.ukhbc'], build],
    [['package', app, ...id, '--output', join(app, 'legacy'), '--module', './probe.node'], host], [['build', app, '--aot'], host],
    [['package', app, ...id, '--output', join(app, 'legacy'), '--update-key', join(app, 'pub.pem')], hermes],
  ]) {
    const result = run(args);
    assert.deepEqual([result.status, result.stdout, result.stderr], [1, '', error], args.join(' '));
  }
  for (const args of [['link', app, '--url', 'app://x'], ['dev', app, '--windows', '2'], ['doctor', app, '--url', 'app://x'], ['dev', app, '--inspect'],
    ['package', app, ...id, '--output', join(app, 'legacy'), '--target', 'linux-x64'], ['doctor', app, '--engine', 'unknown']]) {
    const result = run(args);
    assert.deepEqual([result.status, result.stdout], [1, ''], args.join(' '));
    assert.match(result.stderr, usage, args.join(' '));
  }
  assert.ok(!existsSync(join(app, 'legacy')));
});

test('Linux x64: UNIKIT_DESKTOP_HOST, legacy-only options and --engine legacy keep the C++ host path', { skip: system !== 'linux' || process.arch !== 'x64' }, t => {
  const app = fixture(t);
  const { dir, run } = checkout(t);
  const missing = `unikit-engine: Missing runtime: ${dir}/.build/runtime/rn-host. Run bun run runtime:build in unikit-engine or set UNIKIT_DESKTOP_HOST to a Linux x64 host\n`;
  const env = { UNIKIT_DESKTOP_HOST: '' };
  for (const [args, error] of [
    [['doctor', app], missingClay], [['doctor', app, '--engine', 'legacy'], missing],
    [['doctor', app, '--engine', 'rust'], 'unikit-engine: Missing Rust desktop host: run npm run rust:build in the UniKit source checkout\n'],
    [['link', app, '--url', 'app://x'], missing], [['package', app, ...id, '--output', join(app, 'legacy'), '--target', 'linux-arm64'], 'unikit-engine: Set UNIKIT_DESKTOP_HOST to a Linux arm64 host for cross-packaging\n'],
  ]) {
    const result = run(args, { env });
    assert.deepEqual([result.status, result.stdout, result.stderr], [1, '', error], args.join(' '));
  }
  for (const args of [['doctor', app, '--url', 'app://x'], ['package', app, ...id, '--output', join(app, 'legacy'), '--windows', '2']]) {
    const result = run(args, { env });
    assert.deepEqual([result.status, result.stdout], [1, ''], args.join(' '));
    assert.match(result.stderr, /^unikit-engine: unikit-engine <doctor\|build\|run\|dev\|link\|package> \[project\].*dev\|run: --url URL/, args.join(' '));
  }
  const host = join(dir, 'host.mjs');
  writeFileSync(host, `#!${process.execPath}\n`, { mode: 0o755 });
  const explicit = run(['doctor', app], { env: { UNIKIT_DESKTOP_HOST: host } });
  assert.equal(explicit.status, 0, explicit.stderr);
  const info = JSON.parse(explicit.stdout);
  assert.deepEqual([info.platform, info.host, 'engine' in info], ['linux', host, false]);
  assert.equal(run(['doctor', app, '--engine', 'clay'], { env: { UNIKIT_DESKTOP_HOST: host } }).stderr, missingClay);
  assert.ok(!existsSync(join(app, 'legacy')));
});

test('Linux ARM64 keeps the C++ host as the default and rejects an explicit Clay engine', { skip: system !== 'linux' || process.arch !== 'arm64' }, t => {
  const app = fixture(t);
  const { dir, run } = checkout(t);
  const missing = `unikit-engine: Missing runtime: ${dir}/.build/runtime/rn-host. Set UNIKIT_DESKTOP_HOST to a Linux arm64 host\n`;
  for (const [args, error] of [
    [['doctor', app], missing], [['doctor', app, '--engine', 'legacy'], missing], [['build', app], missing],
    [['doctor', app, '--engine', 'clay'], 'unikit-engine: Unsupported Clay SDK platform linux-arm64: expected darwin-arm64|darwin-x64|linux-x64|win32-x64\n'],
    [['doctor', app, '--engine', 'rust'], 'unikit-engine: Missing Rust desktop host: run npm run rust:build in the UniKit source checkout\n'],
  ]) {
    const result = run(args);
    assert.deepEqual([result.status, result.stdout, result.stderr], [1, '', error], args.join(' '));
  }
});

test('the npm package layout keeps its prebuilt engine and rejects Clay with a build hint', { skip: system !== 'darwin' }, t => {
  const app = fixture(t);
  const { dir, run } = checkout(t, { prebuilt: true });
  assert.equal(clayCheckout(dir), false);
  for (const args of [['doctor', app], ['doctor', app, '--engine', 'legacy']]) {
    const info = JSON.parse(run(args).stdout);
    assert.deepEqual([info.platform, info.engine, info.host], ['macos', 'hermes-rustra', join(dir, 'prebuilt', 'MacOS', 'rn-host')]);
  }
  assert.equal(run(['doctor', app, '--engine', 'bun']).stderr, 'unikit-engine: --engine bun requires a source build of UniKit\n');
  assert.equal(run(['doctor', app, '--engine', 'clay']).stderr, missingClay);
});

test('this checkout reports Clay as the engine of a plain doctor', { skip: !eligible }, t => {
  const app = fixture(t);
  const home = mkdtempSync(join(tmpdir(), 'unikit-route-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, XDG_CACHE_HOME: join(home, 'cache'), XDG_DATA_HOME: join(home, 'data') };
  const result = spawnSync(process.execPath, [engine, 'doctor', app], { encoding: 'utf8', timeout: 20000, env });
  if (result.status === 0) {
    const info = JSON.parse(result.stdout);
    assert.deepEqual([info.platform, info.engine, info.sdk.platform, info.sdk.version], [native, 'clay', `${system}-${process.arch}`, CLAY_RELEASE]);
    assert.ok(existsSync(info.host) && existsSync(info.sdk.library));
  } else {
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^unikit-engine: .*Clay (host|SDK)/);
    assert.doesNotMatch(result.stderr, /Hermes|macOS host|runtime:|Rust desktop host/);
  }
  const legacy = spawnSync(process.execPath, [engine, 'doctor', app, '--engine', 'legacy'], { encoding: 'utf8', timeout: 20000, env });
  if (legacy.status === 0) assert.equal(JSON.parse(legacy.stdout).engine, system === 'darwin' ? 'hermes-rustra' : system === 'win32' ? 'rust' : undefined);
  else assert.match(legacy.stderr, /^unikit-engine: Missing (Hermes host|macOS host|runtime|Rust desktop host)/);
});
