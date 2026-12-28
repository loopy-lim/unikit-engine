import assert from 'node:assert/strict';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {generateKeyPairSync, randomUUID, sign} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:https';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {digest, json} from '../../src/project.mjs';
import {signingData, supportDirectory} from '../../src/updates.mjs';

if (process.platform !== 'darwin') throw new Error('Requires macOS');
const aot = process.argv.includes('--aot');
const id = `dev.unikit.test-${randomUUID()}`;
const data = supportDirectory(id);
assert.ok(!existsSync(data));
const root = realpathSync(mkdtempSync(join(tmpdir(), 'unikit-bun-')));
const cli = resolve('bin/unikit-engine.mjs');
const watcher = join(root, 'watch');
const app = join(root, 'dist/BunProbe.app');
const host = join(app, 'Contents/MacOS/rn-host');
const resources = join(app, 'Contents/Resources');
const update = join(root, 'patch.json');
const exec = (command, args) => execFileSync(command, args, {encoding: 'utf8', timeout: 60000, cwd: root});
const run = (...args) => spawnSync(process.execPath, [cli, ...args], {cwd: root, encoding: 'utf8', timeout: 20000});

async function visible(command, args, executable, env = process.env) {
  const child = spawn(command, args, {cwd: root, env, timeout: 22000});
  const end = once(child, 'close');
  let log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log += chunk; });
  const watch = spawn(watcher, [executable, ...(command === executable ? [String(child.pid)] : [])]);
  const watched = once(watch, 'close');
  try {
    assert.deepEqual(await end, [0, null], log);
    assert.deepEqual(await watched, [0, null], log);
    assert.match(log, /Fabric worker/);
    assert.match(log, /Metal:/);
    assert.match(log, /NATIVE_FINISHED/);
    assert.doesNotMatch(log, /Falling back to JS-based animation/);
    return log;
  } finally {
    if (watch.exitCode === null) watch.kill();
    if (child.exitCode === null) child.kill();
  }
}

try {
  for (const file of ['package.json', 'bun.lock']) copyFileSync(`runtime/js/${file}`, join(root, file));
  exec('bun', ['install', '--ignore-scripts', '--frozen-lockfile']);
  writeFileSync(join(root, 'babel.config.js'), "module.exports = {presets: ['module:@react-native/babel-preset']};\n");
  copyFileSync('test/macos/bun-app.js', join(root, 'index.js'));
  writeFileSync(join(root, 'app.json'), JSON.stringify({name: 'BunProbe'}));
  exec('/usr/bin/swiftc', [resolve('test/macos/installed.swift'), '-o', watcher]);
  exec('/usr/bin/clang', ['-bundle', '-undefined', 'dynamic_lookup', '-I', resolve(dirname(process.execPath), '../include/node'),
    resolve('test/macos/probe.c'), '-o', 'probe.node']);
  mkdirSync(join(root, 'node_modules/probe-adapter'));
  writeFileSync(join(root, 'node_modules/probe-adapter/index.ts'), 'export default {ProbeAdapter: {pid: (): number => process.pid}};');
  writeFileSync(join(root, 'node_modules/probe-adapter/package.json'), '{"name":"probe-adapter","main":"index.ts"}');
  const {publicKey, privateKey} = generateKeyPairSync('ed25519');
  writeFileSync(join(root, 'key.pem'), publicKey.export({format: 'pem', type: 'spki'}));
  const build = [cli, 'build', '--engine', 'bun', '--module', './probe.node', '--id', id, '--update-key', 'key.pem'];
  exec(process.execPath, build);
  const bundle = join(root, 'reference.js');
  copyFileSync(join(resources, 'app.bundle.js'), bundle);
  if (aot) {
    exec(process.execPath, [...build, '--aot']);
    assert.ok(!existsSync(join(resources, 'app.bundle.js')) && !existsSync(join(resources, 'init.js')));
  }
  const config = json(join(resources, 'unikit.json'));
  assert.equal(config.aot, aot);
  const {runtime} = config;
  const source = readFileSync(bundle, 'utf8');
  const before = digest(readFileSync(host));
  const bun = exec('bun', ['-p', 'process.execPath']).trim();
  const doctor = JSON.parse(exec(process.execPath, [cli, 'doctor', '--engine', 'bun']));
  assert.equal(doctor.engine, 'bun');
  const args = [resolve('runtime/portable/bun.mjs'), doctor.host, resolve('runtime/portable/init.js'), bundle, 'BunProbe'];
  const log = await visible(bun, [...args, './probe.node', 'probe-adapter'], bun,
    {...process.env, FB_STORAGE_PATH: join(root, 'dev.sqlite')});
  assert.match(log, /RN_NATIVE_PROBE_OK/);
  assert.match(log, /TYPESCRIPT_ADAPTER_OK/);
  assert.match(log, /APP_LABEL=Bun runtime/);
  const duplicate = run('dev', '--module', './probe.node', '--module', './probe.node');
  assert.equal(duplicate.status, 1, duplicate.stderr);
  assert.match(duplicate.stderr, /duplicate native module: NativeProbe/);
  const clean = {...process.env, PATH: '/usr/bin:/bin'};
  rmSync(join(root, 'probe.node'));
  const first = await visible(host, [], host, clean);
  assert.match(first, /STORED_CITY=null/);
  assert.match(first, /RN_NATIVE_PROBE_OK/);
  function patch(version, code, target = runtime) {
    const signature = sign(null, signingData(target, version, code), privateKey).toString('base64');
    writeFileSync(update, JSON.stringify({version, signature, bundle: code}));
  }
  assert.match(run('run', '--update', 'http://127.0.0.1/update.json').stderr, /require HTTPS/);
  patch(1, source);
  writeFileSync(update, JSON.stringify({...json(update), bundle: 'throw new Error("tampered")'}));
  assert.match(run('run', '--update', update).stderr, /Invalid UniKit update signature/);
  patch(1, source, 'wrong build');
  assert.match(run('run', '--update', update).stderr, /Invalid UniKit update signature/);
  patch(1, source.replace('Bun runtime', 'Patched runtime'));
  writeFileSync(join(root, 'tls.conf'), '[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n');
  exec('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-config', 'tls.conf',
    '-subj', '/CN=127.0.0.1', '-keyout', 'tls.key', '-out', 'tls.crt']);
  const cert = join(root, 'tls.crt');
  const server = createServer({key: readFileSync(join(root, 'tls.key')), cert: readFileSync(cert)},
    (_, response) => response.end(readFileSync(update)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const url = `https://127.0.0.1:${server.address().port}/update.json`;
    const result = await visible(process.execPath, [cli, 'run', '--update', url], host, {...clean, NODE_EXTRA_CA_CERTS: cert});
    assert.match(result, /STORED_CITY=서울역 🚆/);
    assert.match(result, /APP_LABEL=Patched runtime/);
  } finally { server.close(); }
  assert.match(run('run', '--update', update).stderr, /must be newer/);
  patch(2, 'throw new Error("expected update failure")');
  const invalid = run('run', '--update', update);
  assert.equal(invalid.status, 1, invalid.stderr);
  assert.match(invalid.stderr, /expected update failure/);
  const restored = await visible(host, [], host, clean);
  assert.match(restored, /JS update 1/);
  assert.match(restored, /APP_LABEL=Patched runtime/);
  assert.equal(digest(readFileSync(host)), before);
  if (!aot) assert.equal(readFileSync(join(resources, 'app.bundle.js'), 'utf8'), source);
  else {
    assert.match(first, /UniKit: Bun 1\.5\.0/);
    const runner = join(root, 'probe-runner');
    for (const dir of ['bin', 'src', 'runtime/portable']) cpSync(dir, join(runner, dir), {recursive: true});
    mkdirSync(join(runner, '.build/portable'), {recursive: true});
    copyFileSync('.build/portable/bun-app-test.node', join(runner, '.build/portable/unikit_bun.node'));
    symlinkSync(resolve('.build/bun-aot'), join(runner, '.build/bun-aot'));
    copyFileSync('test/macos/animation.js', join(root, 'animation.js'));
    exec(process.execPath, [join(runner, 'bin/unikit-engine.mjs'), 'build', '--aot', '--app', 'AnimationCheck',
      '--entry', 'animation.js', '--id', id]);
    const probe = join(root, 'dist/AnimationCheck.app/Contents');
    assert.ok(!existsSync(join(probe, 'Resources/app.bundle.js')));
    const output = execFileSync(join(probe, 'MacOS/rn-host'), [], {cwd: root, env: clean, timeout: 15000, encoding: 'utf8'});
    assert.match(output, /JS_BLOCKED .*DRAG FLING PRESS_CANCEL RN_SCROLL_PHASES METAL_PRESENTED OK/);
    console.log(output.trim());
  }
  exec('/usr/bin/codesign', ['--verify', '--strict', '--deep', app]);
  console.log(aot ? 'BUN_AOT' : 'BUN_BYTECODE', 'BUN_WORKER NODE_API TYPESCRIPT RN_MODULES GC SQLITE NATIVE_ANIMATED STANDALONE HTTPS SIGNED_JS_UPDATE REPLAY_REJECTED ROLLBACK OK');
} finally {
  rmSync(root, {recursive: true, force: true});
  rmSync(data, {recursive: true, force: true});
}
