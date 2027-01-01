import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir, totalmem} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {json} from '../../src/project.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'unikit-skia-rustra-'));
const app = join(tmp, 'app');
const output = join(tmp, 'package');
const example = join(root, 'examples/rustra-random');
const plugin = json(join(example, 'package.json')).name;
const cli = [join(root, 'bin/unikit-engine.mjs')];
const device = join(root, 'examples/rustra-device-info');
const memory = json(join(device, 'package.json')).name;
const files = join(root, 'examples/rustra-fs');
const storage = json(join(files, 'package.json')).name;
const network = join(root, 'examples/rustra-netinfo');
const netinfo = json(join(network, 'package.json')).name;
const picker = join(root, 'examples/rustra-picker');
const photos = json(join(picker, 'package.json')).name;
const mmkv = join(root, 'examples/rustra-mmkv');
const kv = json(join(mmkv, 'package.json')).name;
const choices = [plugin, memory, storage, netinfo, photos, kv];
const args = [app, '--rustra-plugin', choices.join(',')];
const env = {...process.env, XDG_CACHE_HOME: join(tmp, 'cache'), XDG_DATA_HOME: join(tmp, 'data')};
delete env.UNIKIT_DESKTOP_HOST;
for (const name of ['DISPLAY', 'WAYLAND_DISPLAY', 'WAYLAND_SOCKET']) delete env[name];
const windowed = (marker, command, extra) => execFileSync('python3', ['-B', '-c', `
import ctypes as c, os, subprocess as sp, sys, time
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from smoke import close, virtual_display
marker, tmp, *command = sys.argv[2:]
tmp = Path(tmp)
with virtual_display(tmp) as display:
    lib = c.CDLL('libX11.so.6')
    lib.XOpenDisplay.restype = c.c_void_p
    conn = c.c_void_p(lib.XOpenDisplay(display.encode()))
    log = tmp/f'windowed-{len(list(tmp.glob("windowed-*.log")))}.log'
    app = None
    try:
        with log.open('w') as output:
            app = sp.Popen(command, env=dict(os.environ, DISPLAY=display), stdout=output, stderr=sp.STDOUT)
            deadline = time.monotonic() + 30
            while marker not in log.read_text(errors='replace') and app.poll() is None and time.monotonic() < deadline:
                time.sleep(.05)
            close(lib, conn)
            status = app.wait(timeout=10)
        text = log.read_text(errors='replace')
        sys.stdout.write(text)
        assert marker in text and status == 0, (marker, status)
    finally:
        if app is not None and app.poll() is None:
            app.kill()
            app.wait()
        lib.XCloseDisplay(conn)
`, join(root, 'test'), marker, tmp, ...command], {env: {...env, ...extra}, encoding: 'utf8', timeout: 90000});
let build;
try {
  mkdirSync(app);
  const {dependencies: {react, 'react-native': rn}, devDependencies} = json(join(root, 'test/lists/package.json'));
  writeFileSync(join(app, 'package.json'), JSON.stringify({name: 'RandomDemo', private: true, devDependencies,
    dependencies: {react, 'react-native': rn, 'react-native-get-random-values': '1.11.0', [plugin]: `file:${example}`,
      'react-native-device-info': '15.0.2', [memory]: `file:${device}`,
      'react-native-fs': '2.20.0', [storage]: `file:${files}`,
      '@react-native-community/netinfo': '12.1.6', [netinfo]: `file:${network}`,
      '@react-native-async-storage/async-storage': '3.2.1',
      'react-native-mmkv': '4.3.2', [kv]: `file:${mmkv}`,
      'react-native-image-picker': '8.3.1', [photos]: `file:${picker}`}}));
  writeFileSync(join(app, 'index.js'), `
    require('react-native-get-random-values');
    const {AppRegistry, NativeModules, Text} = require('react-native');
    const React = require('react');
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const data = NativeModules.RNGetRandomValues.getRandomBase64(8);
    if (!bytes.some(Boolean) || !/^[a-zA-Z0-9+/]{11}=$/.test(data)) throw new Error('Invalid random data');
    const {getTotalMemorySync, getUsedMemorySync} = require('react-native-device-info');
    const total = getTotalMemorySync(), used = getUsedMemorySync();
    if (!(used > 0 && used <= total)) throw new Error('Invalid process memory');
    const fs = require('react-native-fs');
    const network = require('@react-native-community/netinfo').default;
    network.configure({reachabilityShouldRun: () => false});
    const {default: legacy, createAsyncStorage} = require('@react-native-async-storage/async-storage');
    AppRegistry.registerComponent('PickerDemo', () => function PickerDemo() {
      const [uri, setUri] = React.useState(null);
      React.useEffect(() => {
        (async () => {
          const {launchImageLibrary, launchCamera} = require('react-native-image-picker');
          const options = {mediaType: 'photo', maxWidth: 32, includeBase64: true};
          if ((await launchCamera(options)).errorCode !== 'camera_unavailable') throw new Error('Camera not available');
          if (!(await launchImageLibrary(options)).didCancel) throw new Error('Expected cancellation');
          const refused = await launchImageLibrary(options);
          if (refused.errorMessage !== 'Invalid or oversized image') throw new Error('Expected invalid file refusal: ' + refused.errorMessage);
          const foreign = await launchImageLibrary(options);
          if (foreign.errorMessage !== 'Invalid or oversized image') throw new Error('Expected non-file URI refusal');
          const result = await launchImageLibrary(options);
          const asset = result.assets?.[0];
          if (asset?.width !== 32 || asset.height !== 16 || !asset.base64 ||
              asset.uri !== 'data:image/png;base64,' + asset.base64) throw new Error('Invalid photo: ' + result.errorMessage);
          setUri(asset.uri);
        })().catch(error => console.error('PICKER_FAILURE', String(error)));
      }, []);
      return uri ? React.createElement(require('react-native').Image, {source: {uri}, style: {width: 100, height: 50}}) : null;
    });
    AppRegistry.registerComponent('LinkDemo', () => function LinkDemo() {
      React.useEffect(() => {
        network.configure({reachabilityUrl: 'http://127.0.0.1:19978/probe', reachabilityShouldRun: () => true});
        return network.addEventListener(state => console.log('LINK=' + state.type + ':' + state.isConnected + ':' + state.isInternetReachable));
      }, []);
      return React.createElement(Text, null, 'link test');
    });
    const file = fs.DocumentDirectoryPath + '/memo.txt';
    AppRegistry.registerComponent('RandomDemo', () => function Demo() {
      const [message, setMessage] = React.useState('checking');
      React.useEffect(() => {
        (async () => {
          const a = createAsyncStorage('매장/one');
          const b = createAsyncStorage('매장/two');
          const release = 'first';
          const previous = release === 'first' ? null : 'first';
          if (await legacy.getItem('release') !== previous || await b.getItem('release') !== previous)
            throw new Error('Invalid AsyncStorage root or previous release');
          const store = require('react-native-mmkv').createMMKV({id: 'orders'});
          if (store.getString('release') !== (previous ?? undefined)) throw new Error('Invalid MMKV root or upgrade');
          store.set('release', release);
          store.set('total', 3.25);
          if (store.getNumber('total') !== 3.25) throw new Error('Invalid MMKV number');
          await legacy.setItem('shared', 'legacy');
          await a.setMany({shared: '한글', empty: ''});
          await b.setItem('shared', 'other');
          const values = await a.getMany(['shared', 'missing', 'empty']);
          if (values.shared !== '한글' || values.missing !== null || values.empty !== '') throw new Error('Invalid batch');
          await a.removeItem('empty');
          if ((await a.getAllKeys()).join() !== 'shared') throw new Error('Invalid keys');
          await a.clear();
          if (await a.getItem('shared') !== null || await b.getItem('shared') !== 'other' ||
              await legacy.getItem('shared') !== 'legacy') throw new Error('Invalid storage isolation');
          const link = await network.fetch();
          if (typeof link.isConnected !== 'boolean') throw new Error('Invalid link state');
          await fs.writeFile(file, '한글 🟢');
          if (!await fs.exists(file) || await fs.readFile(file) !== '한글 🟢') throw new Error('Invalid document');
          await fs.unlink(file);
          if (await fs.exists(file)) throw new Error('Document not removed');
          const code = await fs.readFile(file).then(() => null, error => error.code);
          if (code !== 'ENOENT') throw new Error('Missing ENOENT');
          const counter = fs.DocumentDirectoryPath + '/launches';
          const count = await fs.exists(counter) ? Number(await fs.readFile(counter)) : 0;
          if (release === 'upgrade' && count !== 1) throw new Error('Lost upgrade data');
          await b.setItem('release', release);
          await legacy.setItem('release', release);
          await fs.writeFile(counter, String(count + 1));
          console.log('RUSTRA_OK RAM=' + total);
          setMessage('Rustra random OK RAM=' + total);
        })().catch(error => { console.error('RUSTRA_FAIL ' + String(error)); setMessage(String(error)); });
      }, []);
      return React.createElement(Text, null, message);
    });
  `);
  writeFileSync(join(app, 'babel.config.js'), "module.exports = {presets: ['module:@react-native/babel-preset']};\n");
  execFileSync('bun', ['install', '--ignore-scripts'], {cwd: app, stdio: 'inherit'});
  const doctor = (...args) => JSON.parse(execFileSync(process.execPath, [...cli, 'doctor', ...args], {env, encoding: 'utf8'}));
  const candidates = doctor(app).rustraPlugins;
  assert.equal(candidates.length, choices.length);
  for (const candidate of candidates) {
    assert.equal(candidate.status, 'disabled');
    assert.deepEqual(candidate.selectArgs, ['--rustra-plugin', candidate.name]);
  }
  const plan = doctor(...args);
  assert.equal(plan.engine, 'skia');
  assert.equal(plan.renderer, 'skia');
  assert.equal(plan.runtime, 'hermes-fabric');
  assert.equal(plan.bridge, 'rustra');
  assert.deepEqual(plan.rustraPlugins.map(p => p.status), choices.map(() => 'selected'));
  assert.equal(plan.pluginKey, doctor(app, ...choices.flatMap(name => ['--rustra-plugin', name])).pluginKey);
  assert.equal(plan.nativePackages.find(dep => dep.name === 'react-native-device-info').plugin, memory);
  assert.notEqual(plan.pluginKey, doctor(app, '--rustra-plugin', plugin).pluginKey);
  assert.match(plan.pluginKey, /^[0-9a-f]{64}$/);
  build = join(root, '.build/rustra-plugins', plan.pluginKey);
  assert.equal(plan.host, join(build, 'unikit-skia'));
  assert.equal(plan.hostBuilt, false);
  assert.equal(plan.nativePackages.find(dep => dep.name === 'react-native-get-random-values').plugin, plugin);
  execFileSync(process.execPath, [...cli, 'package', ...args, '--id', 'dev.unikit.random', '--output', output], {env, stdio: 'inherit'});
  assert.equal(doctor(...args).hostBuilt, true);
  const packaged = json(join(output, 'runtime.json'));
  assert.equal(packaged.engine, 'skia');
  assert.equal(packaged.runtime, 'hermes-fabric');
  assert.equal(packaged.pluginKey, plan.pluginKey);
  assert.deepEqual(packaged.files.filter(file => file.endsWith('-LICENSE')).map(file => file.replace('-LICENSE', '')).sort(),
    ['HERMES', 'REANIMATED', 'RN', 'RUSTRA', 'SKIA', 'WORKLETS']);
  const mismatch = spawnSync(process.execPath, [...cli, 'run', app, '--output', output], {env, encoding: 'utf8', timeout: 10000});
  assert.match(mismatch.stderr, /Incompatible Rustra plugins/);
  const result = windowed('RUSTRA_OK', [join(output, 'unikit-skia'), 'RandomDemo', output, join(tmp, 'test.sqlite')], {UNIKIT_ENGINE_APP_DATA: tmp});
  assert.ok(result.includes(`RUSTRA_OK RAM=${totalmem()}`), result);
  assert.ok(!result.includes('RUSTRA_FAIL'), result);
  const bundle = join(tmp, 'build');
  execFileSync(process.execPath, [...cli, 'build', ...args, '--output', bundle], {env, stdio: 'inherit'});
  assert.equal(json(join(bundle, 'runtime.json')).pluginKey, plan.pluginKey);
  rmSync(join(build, 'unikit-skia'));
  mkdirSync(plan.data, {recursive: true, mode: 0o700});
  const pinned = windowed('RUSTRA_OK', [process.execPath, ...cli, 'run', ...args, '--output', bundle], {UNIKIT_ENGINE_APP_DATA: plan.data});
  assert.match(pinned, /RUSTRA_OK/);
  assert.ok(!pinned.includes('RUSTRA_FAIL'), pinned);
  assert.equal(doctor(...args).hostBuilt, false);
  console.log('Skia Rustra plugin: RN API → Hermes → Rust → Fabric commit, pinned build/run OK');
} finally {
  rmSync(tmp, {recursive: true, force: true});
  if (build) rmSync(build, {recursive: true, force: true});
}
