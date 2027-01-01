import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {json} from '../../src/project.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'unikit-webview-'));
const app = join(tmp, 'app');
const output = join(tmp, 'package');
const example = join(root, 'examples/rustra-webview');
const plugin = json(join(example, 'package.json')).name;
const cli = join(root, 'bin/unikit-engine.mjs');
const secrets = process.argv.includes('--keychain');
const args = [app, '--engine', 'clay', '--rustra-plugin', secrets ? `${plugin},unikit-rustra-keychain` : plugin];
const env = {...process.env, XDG_CACHE_HOME: join(tmp, 'cache'), XDG_DATA_HOME: join(tmp, 'data')};
for (const key of ['DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'UNIKIT_DESKTOP_HOST']) delete env[key];
let build;
try {
  mkdirSync(app);
  const {dependencies: {react, 'react-native': rn}, devDependencies} = json(join(root, 'test/lists/package.json'));
  writeFileSync(join(app, 'package.json'), JSON.stringify({name: 'StaticDemo', private: true, devDependencies,
    dependencies: {react, 'react-native': rn, ...(secrets && {'react-native-keychain': '11.0.0',
      'unikit-rustra-keychain': `file:${join(root, 'examples/rustra-keychain')}`}), 'react-native-webview': '13.16.0', [plugin]: `file:${example}`}}));
  writeFileSync(join(app, 'index.js'), `
    const React = require('react');
    const {AppRegistry} = require('react-native');
    const {WebView} = require('react-native-webview');
    ${secrets ? `AppRegistry.registerComponent('SecretDemo', () => function SecretDemo() {
      const [message, setMessage] = React.useState('pending');
      React.useEffect(() => {
        const keychain = require('react-native-keychain');
        (async () => {
          const opts = {service: 'private-demo'};
          if (await keychain.hasGenericPassword(opts)) throw Error('Unexpected stored secret');
          await keychain.setGenericPassword('demo', 'synthetic', opts);
          const item = await keychain.getGenericPassword(opts);
          if (item.username !== 'demo' || item.password !== 'synthetic') throw Error('Read failed');
          if (!await keychain.resetGenericPassword(opts) || await keychain.hasGenericPassword(opts)) throw Error('Reset failed');
          setMessage('SecretServiceOK');
        })().catch(error => setMessage(String(error)));
      }, []);
      return React.createElement(require('react-native').Text, null, message);
    });` : ''}
    AppRegistry.registerComponent('StaticDemo', () => () => React.createElement(WebView, {
      javaScriptEnabled: false, scrollEnabled: false, style: {width: 160, height: 100},
      source: {html: '<body style="background:#12ab34;color:#fff"><h1>UniKit</h1></body>'},
    }));
  `);
  writeFileSync(join(app, 'babel.config.js'), "module.exports = {presets: ['module:@react-native/babel-preset']};\n");
  execFileSync('bun', ['install', '--ignore-scripts'], {cwd: app, env, stdio: 'inherit'});
  const plan = JSON.parse(execFileSync(process.execPath, [cli, 'doctor', ...args], {env, encoding: 'utf8'}));
  assert.match(plan.rustraPlugins[0].packageEntry, /\/webview\.js$/);
  build = join(root, '.build/rustra-plugins', plan.pluginKey);
  execFileSync(process.execPath, [cli, 'package', ...args, '--id', 'dev.unikit.staticdemo', '--output', output], {env, stdio: 'inherit'});
  const input = JSON.stringify({type: 'size', width: 400, height: 400, scale: 1, dark: false}) + '\n';
  if (secrets) {
    const run = join(tmp, 'run');
    mkdirSync(run, {mode: 0o700});
    const result = execFileSync('dbus-run-session', ['--', 'sh', '-ec', `
      printf synthetic | gnome-keyring-daemon --unlock --components=secrets --control-directory="$XDG_RUNTIME_DIR/keyring" >/dev/null
      exec "$1/unikit-hermes" SecretDemo "$1" "$HOME/private.sqlite"
    `, 'secret-demo', output], {env: {PATH: process.env.PATH, HOME: tmp, XDG_RUNTIME_DIR: run,
      XDG_DATA_HOME: join(tmp, 'data'), UNIKIT_ENGINE_APP_DATA: tmp}, input, encoding: 'utf8', timeout: 20000});
    assert.match(result, /SecretServiceOK/);
    console.log('Keychain → Hermes → Rustra → private Secret Service OK');
  }
  const render = spawnSync(join(output, 'unikit-hermes'), ['StaticDemo', output, join(tmp, 'test.sqlite')],
    {env, input, encoding: 'utf8', timeout: 20000});
  if (render.error) throw render.error;
  process.stderr.write(render.stderr);
  assert.equal(render.status, 0);
  assert.doesNotMatch(render.stderr, /Fatal server error|error during concurrent rendering/i);
  const scene = render.stdout;
  const match = scene.match(/"asset"\s*:\s*"data:image\/png;base64,([A-Za-z0-9+/=]+)"/);
  assert.ok(match, scene.slice(0, 2000));
  const rgb = execFileSync('magick', ['png:-', '-depth', '8', 'rgb:-'], {input: Buffer.from(match[1], 'base64')});
  assert.equal(rgb.length, 160 * 100 * 3);
  assert.deepEqual([...rgb.subarray(-3)], [18, 171, 52]);
  assert.ok(rgb.includes(Buffer.from([255, 255, 255])));
  console.log('Static WebView → Rustra → sandboxed WebKitGTK → RN Image Fabric PNG OK');
  if (process.argv.includes('--window')) {
    execFileSync('python3', ['-B', join(root, 'test/clay/plugin-webview.py'), output, tmp], {env, stdio: 'inherit'});
  }
} finally {
  rmSync(tmp, {recursive: true, force: true});
  if (build) rmSync(build, {recursive: true, force: true});
}
