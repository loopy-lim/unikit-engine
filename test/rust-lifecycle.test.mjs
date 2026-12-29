import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {launchRust, runRust} from '../src/rust.mjs';

const posix = process.platform !== 'win32';
const handlers = () => process.listenerCount('SIGINT') + process.listenerCount('SIGTERM');
const baseline = handlers();
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const caches = () => readdirSync(tmpdir()).filter(name => name.startsWith('unikit-images-')).sort();

const hostStub = `#!${process.execPath}
import {appendFileSync, existsSync, readFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
const config = JSON.parse(readFileSync(new URL('./host.json', import.meta.url), 'utf8'));
const log = entry => appendFileSync(config.record, JSON.stringify(entry) + '\\n');
if (config.hold) {
  setInterval(() => {}, 1000);
  if (config.hold === 'term') process.on('SIGTERM', () => {});
}
log({pid: process.pid, args: process.argv.slice(2), cwd: process.cwd(), cache: process.env.UNIKIT_IMAGE_CACHE});
process.on('exit', () => log({exit: true, cache: existsSync(process.env.UNIKIT_IMAGE_CACHE)}));
process.stdout.write(JSON.stringify({type: 'size', width: 400, height: 300, scale: 1}) + '\\n');
if (config.garbage) process.stdout.write('{not json\\n');
createInterface({input: process.stdin}).on('line', line => {
  const message = JSON.parse(line);
  log({type: message.type, revision: message.revision});
  if (message.type === 'commit' && !config.hold) {
    const afterWorker = () => {
      const poll = setInterval(() => {
        if (!readFileSync(config.record, 'utf8').includes('"network":true')) return;
        clearInterval(poll);
        process.stdout.write('{not json\\n');
      }, 10);
    };
    process.stdout.write(JSON.stringify({type: 'layout', revision: message.revision, boxes: []}), () => {
      if (config.exit) process.exit(0);
      if (config.afterWorker) afterWorker();
    });
  }
});
process.stdin.on('end', () => log({eof: true, cache: existsSync(process.env.UNIKIT_IMAGE_CACHE)}));
`;

const networkStub = `#!${process.execPath}
import {appendFileSync, readFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
const config = JSON.parse(readFileSync(new URL('./host.json', import.meta.url), 'utf8'));
process.on('SIGTERM', () => {});
const log = entry => appendFileSync(config.record, JSON.stringify(entry) + '\\n');
log({network: true, pid: process.pid});
createInterface({input: process.stdin});
process.stdin.on('end', () => setTimeout(() => { log({networkExit: true}); process.exit(0); }, 200));
`;

const app = (body, unmount = '') => `RN$AppRegistry = {runApplication() {
  nativeModuleProxy.NativeDOMCxx.linkRootNode(1, {});
  const ui = nativeFabricUIManager;
  ${body}
}};
RN$stopSurface = () => {${unmount}};`;
const mount = "ui.completeRoot(1, [ui.createNode(2, 'RCTView', 1, {}, 'view')]);";
const timer = "setTimeout(() => { throw new Error('timer boom'); }, 5);";
const throwing = "throw new Error('unmount boom');";

function temporary(t, prefix) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  return root;
}

function fixture(t, code, config) {
  const root = temporary(t, 'unikit-lifecycle-');
  const binaries = join(root, 'bin');
  mkdirSync(binaries);
  for (const name of ['unikit-engine', 'unikit-network']) {
    writeFileSync(join(binaries, name), name === 'unikit-engine' ? hostStub : networkStub);
    chmodSync(join(binaries, name), 0o755);
  }
  const record = join(root, 'record');
  writeFileSync(join(binaries, 'host.json'), JSON.stringify({...config, record}));
  const dir = join(root, 'app');
  mkdirSync(join(dir, 'assets'), {recursive: true});
  writeFileSync(join(dir, 'app.bundle.js'), code);
  return {root, p: {root, app: 'Lifecycle', entry: 'index.js'}, dir, binaries,
    entries: () => existsSync(record) ? readFileSync(record, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []};
}

function reaped({entries, p}, dir, {loggedExit = true} = {}) {
  const [first, ...rest] = entries();
  assert.deepEqual(first.args, [p.app, join(dir, 'assets')]);
  assert.equal(first.cwd, p.root);
  assert.equal(alive(first.pid), false, 'Rust host still running');
  assert.equal(existsSync(first.cache), false, 'image cache left behind');
  if (loggedExit) assert.ok(rest.some(entry => entry.exit && entry.cache), 'image cache removed before the host exited');
}

function bundleFixture(t, runBuild) {
  const root = temporary(t, 'unikit-bundle-');
  const write = (path, content) => { mkdirSync(dirname(path), {recursive: true}); writeFileSync(path, content); };
  const record = join(root, 'record');
  write(join(root, 'package.json'), JSON.stringify({name: 'lifecycle', main: 'index.js'}));
  write(join(root, 'index.js'), '');
  write(join(root, 'node_modules/metro/package.json'), '{"name":"metro"}');
  write(join(root, 'node_modules/metro/index.js'), `exports.loadConfig = async ({ cwd }, defaults) => ({ ...defaults, projectRoot: cwd });
exports.runBuild = async (config, { out }) => {
  require('node:fs').appendFileSync(${JSON.stringify(record)}, out + '\\n');
  ${runBuild}
};`);
  write(join(root, 'node_modules/@react-native/metro-config/package.json'), '{"name":"@react-native/metro-config"}');
  write(join(root, 'node_modules/@react-native/metro-config/index.js'), `exports.setFrameworkDefaults = () => {};
exports.getDefaultConfig = () => ({ watchFolders: [], resolver: {}, serializer: { getModulesRunBeforeMainModule: () => [], getRunModuleStatement: () => '' } });`);
  write(join(root, 'node_modules/react-native/package.json'), '{"name":"react-native"}');
  write(join(root, 'node_modules/react-native/setup-env.js'), '');
  const runner = join(root, 'runner.mjs');
  const engine = pathToFileURL(fileURLToPath(new URL('../src/rust.mjs', import.meta.url))).href;
  writeFileSync(runner, `import {runRust} from ${JSON.stringify(engine)};
setInterval(() => {}, 1000);
await runRust(JSON.parse(process.argv[2]));
`);
  return {p: {root, app: 'Lifecycle', entry: 'index.js'}, runner, record,
    out: () => existsSync(record) ? readFileSync(record, 'utf8').trim().split('\n').at(-1) : undefined};
}

test('run still opens packages created before the engine rename', {skip: !posix}, async t => {
  const f = fixture(t, app(mount), {exit: true});
  renameSync(join(f.binaries, 'unikit-engine'), join(f.binaries, 'unikit-desktop'));
  await launchRust(f.p, f.dir, f.binaries);
  reaped(f, f.dir);
});

test('IPC failures reap the Rust host and drop its image cache after exit', {skip: !posix}, async t => {
  const cases = [
    ['invalid JSON', app(mount), {garbage: true}, SyntaxError],
    ['oversized frame', app("ui.completeRoot(1, [ui.createNode(2, 'RCTView', 1, {text: 'x'.repeat(9 * 1024 * 1024)}, 'view')]);"), {}, /exceeds 8 MiB/],
    ['receive error', app("throw new Error('fatal boom');"), {}, /fatal boom/],
    ['null failure', app('throw null;'), {}, /Rust application failed/],
    ['frozen failure', app("throw Object.freeze(new Error('initial error'));", throwing), {}, /initial error/],
    ['timer error', app(timer), {}, /timer boom/],
  ];
  for (const [label, code, config, expected] of cases) {
    const f = fixture(t, code, config);
    await assert.rejects(launchRust(f.p, f.dir, f.binaries), expected, label);
    reaped(f, f.dir);
    assert.equal(handlers(), baseline, label);
  }
});

test('a host that blocks stdout and ignores termination is killed after the grace periods', {skip: !posix}, async t => {
  const f = fixture(t, app(timer), {hold: 'term'});
  const started = performance.now();
  await assert.rejects(launchRust(f.p, f.dir, f.binaries), /timer boom/);
  const elapsed = performance.now() - started;
  assert.ok(elapsed >= 5900 && elapsed < 9500, `expected two grace periods before SIGKILL, took ${elapsed}ms`);
  reaped(f, f.dir, {loggedExit: false});
  assert.ok(f.entries().some(entry => entry.eof), 'host never saw stdin end');
  assert.equal(handlers(), baseline);
});

test('SIGTERM during Clay imports cancels before spawning and releases the image cache', {skip: !posix}, async t => {
  const f = fixture(t, app(mount), {});
  writeFileSync(join(f.binaries, 'unikit-clay'), hostStub, {mode: 0o755});
  const before = caches(), code = process.exitCode;
  try {
    const running = launchRust({...f.p, engine: 'clay'}, f.dir, f.binaries);
    process.emit('SIGTERM', 'SIGTERM');
    await running;
    assert.equal(process.exitCode, 143);
    assert.deepEqual(f.entries(), []);
    assert.deepEqual(caches(), before);
    assert.equal(handlers(), baseline);
  } finally { process.exitCode = code; }
});

test('SIGINT and SIGTERM reap the host, drop its cache and remove their handlers', {skip: !posix}, async t => {
  for (const signal of ['SIGINT', 'SIGTERM']) {
    const f = fixture(t, app(mount), {});
    const running = launchRust(f.p, f.dir, f.binaries);
    const deadline = Date.now() + 8000;
    while (!f.entries().some(entry => entry.type === 'commit')) {
      assert.ok(Date.now() < deadline, `host never received a commit (${signal})`);
      await delay(10);
    }
    process.kill(process.pid, signal);
    const previous = process.exitCode;
    try {
      await running;
      assert.equal(process.exitCode, signal === 'SIGINT' ? 130 : 143);
    } finally {
      process.exitCode = previous;
    }
    reaped(f, f.dir);
    assert.equal(handlers(), baseline, signal);
  }
});

test('an unmount error never replaces the original failure and surfaces when it is the only one', {skip: !posix}, async t => {
  const masked = fixture(t, app(timer, throwing), {});
  await assert.rejects(launchRust(masked.p, masked.dir, masked.binaries), error => {
    assert.match(error.message, /timer boom/);
    assert.deepEqual(error.cleanup?.map(cleanup => cleanup.message), ['unmount boom']);
    return true;
  });
  reaped(masked, masked.dir);
  const alone = fixture(t, app(mount, throwing), {exit: true});
  await assert.rejects(launchRust(alone.p, alone.dir, alone.binaries), /unmount boom/);
  reaped(alone, alone.dir);
  assert.equal(handlers(), baseline);
});

test('launchRust waits for the network worker to exit before settling', {skip: !posix}, async t => {
  const request = "nativeModuleProxy.Networking.sendRequest({url: 'https://example.com/', method: 'GET', data: {}, timeout: 5000, responseType: 'text', " +
    'incrementalUpdates: false, withCredentials: false}, () => {});';
  for (const unmount of ['', throwing]) {
    const f = fixture(t, app(`${request} ${mount}`, unmount), {afterWorker: true});
    await assert.rejects(launchRust(f.p, f.dir, f.binaries), error => {
      assert.ok(error instanceof SyntaxError);
      if (unmount) assert.match(error.cleanup?.[0].message, /unmount boom/);
      return true;
    });
    reaped(f, f.dir);
    const worker = f.entries().find(entry => entry.network);
    assert.ok(worker && f.entries().some(entry => entry.networkExit), 'network worker never exited');
    assert.equal(alive(worker.pid), false, 'network worker still running');
    assert.equal(handlers(), baseline);
  }
});

test('a missing host binary leaves no image cache or handler behind', async t => {
  const f = fixture(t, app(mount), {});
  const before = caches();
  await assert.rejects(launchRust(f.p, f.dir, join(f.root, 'missing')), /Missing Rust desktop host/);
  assert.deepEqual(caches(), before);
  assert.equal(handlers(), baseline);
});

test('runRust drops its bundle directory when bundling fails', async t => {
  const f = bundleFixture(t, "throw new Error('bundle failed');");
  await assert.rejects(runRust(f.p), /bundle failed/);
  assert.ok(f.out(), 'bundler never ran');
  assert.equal(existsSync(dirname(f.out())), false);
  assert.equal(handlers(), baseline);
});

test('SIGTERM and SIGINT during bundling drop the bundle directory with the default signal status', {skip: !posix}, async t => {
  const f = bundleFixture(t, 'await new Promise(() => {});');
  for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130]]) {
    rmSync(f.record, {force: true});
    const proc = spawn(process.execPath, [f.runner, JSON.stringify(f.p)], {stdio: ['ignore', 'ignore', 'pipe']});
    t.after(() => proc.kill('SIGKILL'));
    let errors = '';
    proc.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
    const closed = once(proc, 'close');
    const deadline = Date.now() + 8000;
    while (!f.out()) {
      assert.ok(Date.now() < deadline, `bundler never started (${signal}): ${errors}`);
      await delay(10);
    }
    const out = f.out();
    proc.kill(signal);
    assert.deepEqual(await closed, [code, null], errors);
    assert.equal(existsSync(dirname(out)), false, `bundle directory left behind (${signal})`);
  }
});
