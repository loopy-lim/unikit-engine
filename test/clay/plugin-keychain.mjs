import assert from 'node:assert/strict';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import adapter from '../../examples/rustra-keychain/adapter.js';

const plugin = fileURLToPath(new URL('../../examples/rustra-keychain/', import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'unikit-keychain-'));
const env = {PATH: process.env.PATH, HOME: tmp, XDG_RUNTIME_DIR: join(tmp, 'run'), XDG_DATA_HOME: join(tmp, 'data')};
let session, closed;
try {
  mkdirSync(env.XDG_RUNTIME_DIR, {mode: 0o700});
  mkdirSync(join(tmp, 'src'));
  writeFileSync(join(tmp, 'Cargo.toml'), `[package]
name = "keychain-test"
version = "0.0.0"
edition = "2024"
[dependencies]
unikit-rustra-keychain = {path = ${JSON.stringify(plugin)}}
unikit-bridge = "=0.13.1"
serde_json = "1"
`);
  writeFileSync(join(tmp, 'src/main.rs'), `fn main() {
    let package = unikit_rustra_keychain::register_commands(unikit_bridge::Package::builder("test")).build();
    let (name, input): (String, serde_json::Value) = serde_json::from_reader(std::io::stdin()).unwrap();
    let result = package.invoke_json(&name, input).unwrap();
    println!("{result}");
}`);
  execFileSync('cargo', ['build', '--quiet', '--target-dir', join(tmp, 'target')], {cwd: tmp, stdio: 'inherit'});
  execFileSync('npm', ['pack', '--silent', '--ignore-scripts', 'react-native-keychain@11.0.0'], {cwd: tmp});
  execFileSync('tar', ['xf', 'react-native-keychain-11.0.0.tgz'], {cwd: tmp});
  mkdirSync(join(tmp, 'node_modules/react-native'), {recursive: true});
  writeFileSync(join(tmp, 'node_modules/react-native/index.js'), 'module.exports = {};');
  const require = createRequire(join(tmp, 'index.js'));
  session = spawn('dbus-run-session', ['--', 'sh', '-ec', `
    printf synthetic | gnome-keyring-daemon --unlock --components=secrets --control-directory="$XDG_RUNTIME_DIR/keyring" >/dev/null
    printf '%s\\n' "$DBUS_SESSION_BUS_ADDRESS"
    read finish
  `], {env, stdio: ['pipe', 'pipe', 'inherit']});
  closed = once(session, 'close');
  const lines = createInterface({input: session.stdout});
  const [address] = await Promise.race([once(lines, 'line'), closed]);
  env.DBUS_SESSION_BUS_ADDRESS = address;
  assert.match(env.DBUS_SESSION_BUS_ADDRESS, /^unix:/);
  const app = join(tmp, 'one');
  env.UNIKIT_ENGINE_APP_DATA = app;
  const manager = adapter((name, input) => {
    const run = spawnSync(join(tmp, 'target/debug/keychain-test'), [], {
      env, input: JSON.stringify([name, input]), encoding: 'utf8', timeout: 15000,
    });
    if (run.status !== 0) throw new Error(run.stderr || 'Command failed');
    return JSON.parse(run.stdout);
  });
  require('react-native').TurboModuleRegistry = {getEnforcing(name) {
    assert.equal(name, 'RNKeychainManager');
    return manager;
  }};
  const api = require('./package');
  const options = {service: 'demo'};
  assert.equal(await api.getGenericPassword(options), false);
  assert.deepEqual(await api.setGenericPassword('가', '🔐', options), {...options, storage: 'keychain'});
  assert.equal(await api.hasGenericPassword(options), true);
  assert.equal(await api.hasGenericPassword(), false);
  await api.setGenericPassword('test', 'synthetic');
  await assert.rejects(api.setGenericPassword('x', 'y', {...options, accessControl: 'BiometryAny'}), /Unsupported/);
  env.UNIKIT_ENGINE_APP_DATA = join(tmp, 'two');
  assert.equal(await api.getGenericPassword(options), false);
  assert.equal(await api.resetGenericPassword(options), false);
  env.UNIKIT_ENGINE_APP_DATA = app;
  assert.deepEqual(await api.getGenericPassword(options), {...options, storage: 'keychain', username: '가', password: '🔐'});
  await api.setGenericPassword('new', 'other', options);
  assert.equal((await api.getGenericPassword(options)).username, 'new');
  assert.equal(await api.resetGenericPassword(options), true);
  assert.equal(await api.hasGenericPassword(options), false);
  assert.equal((await api.getGenericPassword()).password, 'synthetic');
  assert.equal(await api.resetGenericPassword(), true);
  execFileSync('gdbus', ['call', '--session', '--dest', 'org.freedesktop.secrets', '--object-path',
    '/org/freedesktop/secrets', '--method', 'org.freedesktop.Secret.Service.Lock',
    "['/org/freedesktop/secrets/collection/login']"], {env});
  await assert.rejects(api.hasGenericPassword(), /locked/);
  await assert.rejects(api.setGenericPassword('test', 'synthetic'), /locked/);
  delete env.UNIKIT_ENGINE_APP_DATA;
  await assert.rejects(api.getGenericPassword(), /Missing application storage/);
  env.UNIKIT_ENGINE_APP_DATA = app;
  env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${tmp}/missing`;
  await assert.rejects(api.setGenericPassword('test', 'synthetic'), /Secret Service unavailable/);
} finally {
  session?.stdin.end('done\n');
  await closed;
  rmSync(tmp, {recursive: true, force: true});
}
console.log('react-native-keychain → Rustra → private GNOME Keyring OK');
