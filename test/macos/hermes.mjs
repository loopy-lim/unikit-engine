import assert from 'node:assert/strict';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {generateKeyPairSync, randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:https';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {digest, json} from '../../src/project.mjs';
import {signHermesUpdate, supportDirectory, updates} from '../../src/updates.mjs';

if (process.platform !== 'darwin') throw new Error('Requires macOS');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'unikit-hermes-')));
const cli = resolve('bin/unikit-engine.mjs');
const watcher = join(root, 'watch');
const app = join(root, 'dist/Probe.app');
const host = join(app, 'Contents/MacOS/rn-host');
const resources = join(app, 'Contents/Resources');
const exec = (command, args) => execFileSync(command, args, {cwd: root, encoding: 'utf8', timeout: 60000});
const run = (...args) => spawnSync(process.execPath, [cli, ...args], {cwd: root, encoding: 'utf8', timeout: 20000});
const {publicKey, privateKey} = generateKeyPairSync('ed25519');
const id = `dev.unikit.hermes-${randomUUID()}`;
const data = supportDirectory(id);
assert.ok(!existsSync(data));

async function visible(update, kill = false) {
  const env = {...process.env, PATH: '/usr/bin:/bin', NODE_EXTRA_CA_CERTS: join(root, 'tls.crt')};
  const child = spawn(update ? process.execPath : host, update ? [cli, 'run', '--update', update] : [],
    {cwd: update ? root : tmpdir(), env, timeout: 20000});
  const end = once(child, 'close');
  let log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
    log += chunk;
    if (kill && log.includes('HERMES_NATIVE_FINISHED')) child.kill('SIGKILL');
  });
  if (kill) {
    assert.deepEqual(await end, [null, 'SIGKILL'], log);
  } else {
    const watch = spawn(watcher, [host, ...(!update ? [String(child.pid)] : [])]);
    const [exit, seen] = await Promise.all([end, once(watch, 'close')]);
    assert.deepEqual(exit, [0, null], log);
    assert.deepEqual(seen, [0, null], log);
  }
  assert.match(log, /HERMES_NATIVE_FINISHED/);
  assert.doesNotMatch(log, /Falling back to JS-based animation/);
  return log;
}

try {
  for (const file of ['package.json', 'bun.lock']) copyFileSync(`runtime/js/${file}`, join(root, file));
  exec('bun', ['install', '--ignore-scripts', '--frozen-lockfile']);
  exec('/usr/bin/swiftc', [resolve('test/macos/installed.swift'), '-o', watcher]);
  writeFileSync(join(root, 'key.pem'), publicKey.export({format: 'pem', type: 'spki'}));
  writeFileSync(join(root, 'private.pem'), privateKey.export({format: 'pem', type: 'pkcs8'}), {mode: 0o600});
  writeFileSync(join(root, 'tls.conf'), '[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n');
  exec('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-config', 'tls.conf',
    '-subj', '/CN=127.0.0.1', '-keyout', 'tls.key', '-out', 'tls.crt']);
  writeFileSync(join(root, 'babel.config.js'), `
    module.exports = api => {
      const profile = api.caller(caller => caller?.unstable_transformProfile);
      if (profile !== 'hermes-stable') throw new Error('Missing Hermes transform profile');
      return {presets: ['module:@react-native/babel-preset']};
    };
  `);
  writeFileSync(join(root, 'app.json'), JSON.stringify({name: 'Probe'}));
  writeFileSync(join(root, 'failure.js'), 'throw new Error("expected Hermes failure");\n');
  const custom = process.argv.includes('--calculator');
  copyFileSync(`test/macos/resources/${custom ? 'rustra' : 'engine'}.js`, join(root, 'rustra.js'));
  const source = `
    import React from 'react';
    import {Animated, AppRegistry, Text, TurboModuleRegistry} from 'react-native';
    if (!globalThis.HermesInternal || globalThis.Bun) throw new Error('Wrong JS engine');
    const db = TurboModuleRegistry.getEnforcing('RNCAsyncStorage');
    db.multiGet(['city'], (error, rows) => {
      if (error) throw new Error('Storage read failed');
      console.log('CITY=' + rows[0][1]);
      db.multiSet([['city', '서울역']], failure => { if (failure) throw new Error('Storage write failed'); });
    });
    function Probe() {
      const value = React.useRef(new Animated.Value(0)).current;
      React.useEffect(() => {
        const timer = setTimeout(() => requestAnimationFrame(() => {
          Animated.timing(value, {duration: 100, toValue: 1, useNativeDriver: true}).start(({finished}) => {
            if (finished) console.log('HERMES_NATIVE_FINISHED original');
          });
        }), 480);
        return () => clearTimeout(timer);
      }, [value]);
      return <Animated.View style={{opacity: value}}><Text>original</Text></Animated.View>;
    }
    AppRegistry.registerComponent('Probe', () => Probe);
  `;
  writeFileSync(join(root, 'index.js'), source);
  assert.equal(JSON.parse(exec(process.execPath, [cli, 'doctor', '--engine', 'legacy'])).engine, 'hermes-rustra');
  let previous;
  for (const engine of ['hermes', 'hermes-rustra']) {
    const rustra = engine === 'hermes-rustra';
    const flags = ['--engine', rustra ? 'legacy' : engine];
    const entry = rustra ? ['--entry', 'rustra.js'] : [];
    writeFileSync(join(root, 'index.js'), source);
    exec(process.execPath, [cli, 'build', ...flags, ...entry, '--id', id, '--update-key', 'key.pem']);
    const config = json(join(resources, 'unikit.json'));
    assert.equal(config.engine, engine);
    const dir = join(data, 'updates', config.runtime);
    const base = readFileSync(join(resources, 'app.bundle.hbc'));
    const hashes = () => [host, ...['init.hbc', 'app.bundle.hbc'].map(name => join(resources, name))].map(path => digest(readFileSync(path)));
    const before = hashes();
    for (const name of ['init', 'app.bundle']) {
      assert.ok(!existsSync(join(resources, name + '.js')));
      assert.equal(readFileSync(join(resources, name + '.hbc')).readUInt32LE(8), 99);
    }
    const links = exec('/usr/bin/otool', ['-L', host]);
    assert.match(links, /@executable_path\/\.\.\/Frameworks\/libhermesvm\.dylib/);
    assert.doesNotMatch(links, /JavaScriptCore|\/opt\/homebrew/);
    const first = await visible();
    assert.match(first, /HERMES_NATIVE_FINISHED original/);
    assert.equal(first.includes(custom ? 'RUSTRA_HERMES_ADD_OK' : 'RUSTRA_ENGINE_OK'), rustra);
    const failed = run('dev', ...flags, '--entry', 'failure.js');
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stderr, /expected Hermes failure/);
    const patch = (n, args) => {
      exec(process.execPath, [cli, 'patch', ...args, '--version', String(n), '--sign-key', 'private.pem']);
      return join(root, `dist/update-${n}.ukhbc`);
    };
    writeFileSync(join(root, 'index.js'), source.replaceAll('original', 'patched'));
    const path = patch(1, entry);
    const bytes = readFileSync(path);
    if (previous) {
      writeFileSync(join(root, 'other.ukhbc'), previous);
      assert.match(run('run', '--update', 'other.ukhbc').stderr, /incompatible build/);
    }
    previous = bytes;
    const corrupt = Buffer.from(bytes);
    corrupt[corrupt.length - 1] ^= 1;
    writeFileSync(join(root, 'bad.ukhbc'), corrupt);
    assert.match(run('run', '--update', 'bad.ukhbc').stderr, /Invalid UniKit update signature/);
    assert.match(run('run', '--update', 'http://127.0.0.1/test').stderr, /require HTTPS/);
    const wrong = Buffer.from(base);
    wrong.writeUInt32LE(98, 8);
    assert.throws(() => signHermesUpdate(config, 1, wrong, privateKey), /Invalid Hermes update/);
    const server = createServer({key: readFileSync(join(root, 'tls.key')), cert: readFileSync(join(root, 'tls.crt'))},
      (_, response) => response.end(bytes));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const trial = await visible(`https://127.0.0.1:${server.address().port}/update.ukhbc`);
      assert.match(trial, /HBC update 1 \(trial\)/);
      assert.match(trial, /HERMES_NATIVE_FINISHED patched/);
      assert.match(trial, /CITY=서울역/);
      assert.equal(trial.includes(custom ? 'RUSTRA_HERMES_ADD_OK' : 'RUSTRA_ENGINE_OK'), rustra);
    } finally { server.close(); }
    assert.match(run('run', '--update', path).stderr, /must be newer/);
    const failure = patch(2, ['--entry', 'failure.js']);
    const invalid = run('run', '--update', failure);
    assert.equal(invalid.status, 1, invalid.stderr);
    assert.match(invalid.stderr, /expected Hermes failure/);
    const pending = join(dir, 'pending.ukhbc');
    writeFileSync(pending, corrupt);
    const rejected = spawnSync(host, [], {encoding: 'utf8', timeout: 5000});
    assert.equal(rejected.status, 1, rejected.stderr);
    assert.match(rejected.stderr, /Invalid Hermes update signature/);
    assert.ok(!existsSync(pending));
    writeFileSync(join(root, 'next.ukhbc'), signHermesUpdate(config, 3, base, privateKey));
    await updates(config).stage(join(root, 'next.ukhbc'));
    assert.match(await visible(null, true), /HBC update 3 \(trial\)/);
    const restored = await visible();
    assert.match(restored, /HBC update 1\n/);
    assert.match(restored, /HERMES_NATIVE_FINISHED patched/);
    writeFileSync(join(dir, 'active.ukhbc'), corrupt);
    const fallback = await visible();
    assert.match(fallback, /Rejected active update/);
    assert.match(fallback, /HERMES_NATIVE_FINISHED original/);
    assert.deepEqual(hashes(), before);
    exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
    for (const path of ['update-1.ukhbc', 'update-2.ukhbc']) rmSync(join(root, 'dist', path));
    console.log(engine, 'BYTECODE METAL TIMER RAF NATIVE_ANIMATED SQLITE HTTPS SIGNED_HBC REPLAY_REJECTED TAMPER_REJECTED ROLLBACK SIGKILL SIGNATURE OK');
  }
} finally {
  rmSync(root, {recursive: true, force: true});
  rmSync(data, {recursive: true, force: true});
}
