import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {test} from 'node:test';
import {createContext, runInContext} from 'node:vm';
import {mobileBridge} from '../src/mobile.mjs';
import {createFabric} from '../src/rust-fabric.mjs';
import {checkLinuxModule, nativePackages} from '../src/native-packages.mjs';
import {resolveEntry} from '../src/project.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'unikit-app-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const put = (path, text) => {
    mkdirSync(dirname(join(root, path)), {recursive: true});
    writeFileSync(join(root, path), text);
  };
  return {root, put};
}

test('project discovery finds hoisted packages without executing native configs or editing the app', t => {
  const {root, put} = fixture(t);
  const app = join(root, 'packages/app');
  const pkg = JSON.stringify({dependencies: {'react-native-svg': '*', '@example/camera': '*', 'plain-js': '*'}});
  put('packages/app/package.json', pkg);
  put('node_modules/react-native-svg/package.json', '{"version":"15.16.0"}');
  put('node_modules/@example/camera/package.json', '{"codegenConfig":{"name":"Camera"}}');
  put('node_modules/@example/camera/react-native.config.js', 'throw new Error("do not run")');
  put('node_modules/@example/camera/android/build.gradle.kts', '');
  put('node_modules/plain-js/package.json', '{}');
  for (const file of ['index.ios.js', 'index.android.js', 'index.linux.js', 'index.js']) put('packages/app/' + file, '');
  for (const platform of ['ios', 'android', 'linux']) assert.equal(resolveEntry(app, 'index', undefined, platform), `index.${platform}.js`);
  assert.equal(resolveEntry(app, 'index', 'index.js', 'android'), 'index.js');
  const deps = nativePackages(app, 'linux', 'clay');
  assert.deepEqual(deps.map(d => [d.name, d.adapter]), [['@example/camera', null], ['react-native-svg', 'RNSVGSvgView']]);
  assert.equal(deps[0].android, true);
  assert.equal(nativePackages(app, 'linux', 'rust')[1].adapter, null);
  assert.equal(readFileSync(join(app, 'package.json'), 'utf8'), pkg);
  assert.ok(!existsSync(join(app, 'node_modules')));
});

test('Linux reports the AsyncStorage module used by the installed RN package', t => {
  const {root, put} = fixture(t);
  const name = '@react-native-async-storage/async-storage';
  put('package.json', JSON.stringify({dependencies: {[name]: '*'}}));
  for (const [version, expected] of [['2.2.0', 'RNCAsyncStorage'], ['3.2.1', 'RNAsyncStorage']]) {
    put(`node_modules/${name}/package.json`, JSON.stringify({name, version}));
    assert.equal(nativePackages(root, 'linux', 'hermes-fabric')[0].adapter, expected);
  }
});

test('Linux reports linked adapters within supported version ranges', t => {
  const {root, put} = fixture(t);
  put('package.json', JSON.stringify({dependencies: {
    'react-native-reanimated': '*', 'react-native-worklets': '*', '@react-native-clipboard/clipboard': '*',
    'react-native-gesture-handler': '*',
  }}));
  for (const [name, version] of [['react-native-reanimated', '4.8.1'], ['react-native-worklets', '0.13.0'],
    ['@react-native-clipboard/clipboard', '1.0.0'], ['react-native-gesture-handler', '2.0.0']]) {
    put(`node_modules/${name}/package.json`, JSON.stringify({name, version, codegenConfig: {name: 'Spec'}}));
  }
  const deps = nativePackages(root, 'linux', 'hermes-fabric');
  assert.deepEqual(deps.map(d => [d.adapter, d.support]), [
    ['RNCClipboard', 'partial'], [null, 'version-mismatch'], ['ReanimatedModule', 'partial'], [null, 'version-mismatch'],
  ]);
  assert.equal(deps.at(-1).requiredVersion, '>=0.14.1 <0.15.0');
  assert.throws(() => checkLinuxModule('react-native-worklets', join(root, 'node_modules/react-native-worklets/src/index.ts')),
    /requires >=0\.14\.1 <0\.15\.0, found 0\.13\.0/);
  const reanimated = join(root, 'node_modules/react-native-reanimated/src/index.ts');
  checkLinuxModule('react-native-reanimated', reanimated);
  assert.throws(() => checkLinuxModule('react-native-worklets', reanimated), /cannot verify Metro/);
  assert.throws(() => checkLinuxModule('react-native-gesture-handler', undefined), /cannot verify Metro/);
  assert.equal(nativePackages(root, 'linux', 'clay').find(d => d.name === 'react-native-reanimated').adapter, null);
});

test('Linux compatibility ranges accept newer versions of supported majors and reject outside ranges', t => {
  const {root, put} = fixture(t);
  const cases = [
    ['react-native-screens', '4.30.1', 'RNSScreen'],
    ['react-native-svg', '15.16.0', 'RNSVGSvgView'],
    ['react-native-reanimated', '4.9.0', 'ReanimatedModule'],
    ['react-native-worklets', '0.14.2', 'WorkletsModule'],
    ['react-native-gesture-handler', '3.6.0', 'RNGestureHandlerModule'],
    ['react-native-screens', '5.0.0', null],
    ['react-native-svg', '16.0.0', null],
    ['react-native-reanimated', '3.19.0', null],
    ['react-native-worklets', '0.15.0', null],
  ];
  for (const [name, version, adapter] of cases) {
    const dir = join(root, 'node_modules', name);
    put(`node_modules/${name}/package.json`, JSON.stringify({name, version}));
    put(`node_modules/${name}/index.js`, '');
    put('package.json', JSON.stringify({dependencies: {[name]: '*'}}));
    const [dep] = nativePackages(root, 'linux', 'hermes-fabric');
    assert.equal(dep.adapter, adapter, `${name}@${version}`);
    assert.equal(dep.support, adapter ? 'partial' : 'version-mismatch', `${name}@${version}`);
    if (adapter) checkLinuxModule(name, join(dir, 'index.js'));
    else assert.throws(() => checkLinuxModule(name, join(dir, 'index.js')), /requires >=/);
  }
});

test('mobile startup links safe area metrics and uses only a single unambiguous app registration', () => {
  for (const [keys, explicit, expected] of [[['LogBox', 'Real'], false, 'Real'], [['Real', 'Second'], false, 'pkg'], [['Real'], true, 'pkg']]) {
    const calls = [];
    const g = createContext({TextEncoder, TextDecoder, atob, btoa, crypto, queueMicrotask, __unikitApiLevel: 35,
      __unikitPost() {}, __unikitWake() {}, __unikitNow: () => 1, __unikitLoadApp() {
        g.__unikitLink(['RNCSafeAreaContext'], explicit);
        g.RN$AppRegistry = {getAppKeys: () => keys, runApplication: key => calls.push(key)};
      }});
    runInContext(mobileBridge('pkg', 'android', 'clay'), g);
    g.__unikitStart(360, 640, 3);
    assert.deepEqual(calls, [expected]);
    const {frame} = g.nativeModuleProxy.RNCSafeAreaContext.getConstants().initialWindowMetrics;
    assert.deepEqual([frame.width, frame.height], [360, 640]);
    assert.equal(g.nativeModuleProxy.PlatformConstants.getConstants().Version, 35);
    const updates = [];
    g.RN$registerCallableModule('RCTDeviceEventEmitter', () => ({emit: (name, data) => updates.push([name, data.tag, data.value])}));
    g.__unikitReceive(JSON.stringify({type: 'animated', events: [{tag: 5, value: 2.5}]}));
    assert.deepEqual(updates, [['onAnimatedValueUpdate', 5, 2.5]]);
    g.__unikitClose();
  }
});

test('mobile startup exposes locale and bounded random bytes only for linked packages', () => {
  const g = createContext({TextEncoder, TextDecoder, atob, btoa, crypto, queueMicrotask,
    __unikitPost() {}, __unikitWake() {}, __unikitNow: () => 1});
  runInContext(mobileBridge('Test', 'android', 'clay'), g);
  assert.equal(g.nativeModuleProxy.RNGetRandomValues, undefined);
  g.__unikitLink(['RNGetRandomValues', 'IntlLocalize'], false);
  const {getRandomBase64} = g.nativeModuleProxy.RNGetRandomValues;
  assert.equal(Buffer.from(getRandomBase64(65536), 'base64').length, 65536);
  assert.equal(getRandomBase64(0), '');
  for (const n of [-1, 0.1, 65537, Infinity]) assert.throws(() => getRandomBase64(n), /Invalid random/);
  assert.equal(g.navigator.languages[0], Intl.DateTimeFormat().resolvedOptions().locale);
  g.__unikitClose();
});

test('iOS initial safe area, edge modes and inset-only updates use logical points', () => {
  const frames = [], events = [];
  const g = createContext({TextEncoder, TextDecoder, atob, btoa, crypto, queueMicrotask,
    __unikitPost: raw => frames.push(JSON.parse(raw)), __unikitWake() {}, __unikitNow: () => 1,
    __unikitLoadApp() {
      g.__unikitLink(['RNCSafeAreaContext'], false);
      g.RN$AppRegistry = {runApplication() {}};
    }});
  runInContext(mobileBridge('Test', 'ios', 'clay'), g);
  const insets = {top: 47, left: 0, bottom: 34, right: 0};
  g.__unikitStart(390, 844, 3, insets);
  const {initialWindowMetrics} = g.nativeModuleProxy.RNCSafeAreaContext.getConstants();
  assert.equal(initialWindowMetrics.insets.top, 47);
  const ui = g.nativeFabricUIManager;
  ui.registerEventHandler((handle, name, data) => events.push([name, data]));
  g.nativeModuleProxy.NativeDOMCxx.linkRootNode(1, {});
  const provider = ui.createNode(2, 'RNCSafeAreaProvider', 1, {onLayout: true}, {});
  ui.appendChild(provider, ui.createNode(4, 'RNCSafeAreaView', 1, {paddingTop: 8, paddingBottom: 38,
    edges: {top: 'additive', bottom: 'maximum'}}, {}));
  ui.appendChild(provider, ui.createNode(5, 'SafeAreaView', 1, {paddingLeft: 4}, {}));
  ui.completeRoot(1, [provider]);
  const layout = revision => g.__unikitReceive(JSON.stringify({type: 'layout', revision, boxes: [[2, 0, 10, 390, 834]]}));
  assert.match(frames[0].tree[0].children[0].style, /padding-top:55px/);
  assert.match(frames[0].tree[0].children[0].style, /padding-bottom:38px/);
  assert.match(frames[0].tree[0].children[1].style, /padding-left:4px/);
  assert.match(frames[0].tree[0].children[1].style, /padding-top:47px/);
  layout(1);
  g.__unikitReceive(JSON.stringify({type: 'size', width: 390, height: 844, scale: 3, insets: {...insets, top: 59}}));
  layout(2);
  assert.deepEqual(events.map(([name, data]) => [name, data.insets?.top]), [['topLayout', undefined], ['topInsetsChange', 37], ['topInsetsChange', 49]]);
  assert.equal(initialWindowMetrics.insets.top, 47);
  g.__unikitClose();
});

test('desktop fabric bridge applies safe area insets to SafeAreaView components', () => {
  const trees = [];
  const fabric = createFabric(tree => trees.push(tree), () => {}, () => {});
  fabric.dom.linkRootNode(1, {});
  const ui = fabric.manager;
  const root = ui.createNode(2, 'RNCSafeAreaView', 1, {paddingTop: 8, paddingBottom: 38,
    edges: {top: 'additive', bottom: 'maximum'}}, {});
  ui.completeRoot(1, [root, ui.createNode(3, 'SafeAreaView', 1, {paddingLeft: 4}, {})]);
  fabric.safeArea(390, 844, {top: 47, left: 0, bottom: 34, right: 0});
  fabric.redraw();
  assert.equal(trees.at(-1)[0].props.paddingTop, 55);
  assert.equal(trees.at(-1)[0].props.paddingBottom, 38);
  assert.equal(trees.at(-1)[1].props.paddingTop, 47);
  assert.equal(trees.at(-1)[1].props.paddingLeft, 4);
  assert.equal(trees.at(-1)[1].props.paddingBottom, 34);
});

test('automatic SDK repair never overwrites an unmanaged directory or switches renderer', t => {
  const {root, put} = fixture(t);
  cpSync('src', join(root, 'src'), {recursive: true});
  put('runtime/rust/Cargo.toml', '');
  const sdk = '.build/clay-mobile-sdk/android-arm64/';
  put(sdk + 'keep', 'original');
  put('src/clay-source.mjs', `throw new Error('source build failed')`);
  const run = () => spawnSync(process.execPath, ['--input-type=module', '-e',
    `import {prepareRuntime} from './src/runtime-setup.mjs'; await prepareRuntime('android', true)`], {cwd: root, encoding: 'utf8'});
  assert.match(run().stderr, /Refusing to replace unmanaged Clay SDK/);
  put(sdk + 'clay-sdk.json', '{}');
  const failed = run();
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /source build failed/);
  assert.ok(existsSync(join(root, '.build/clay-setup.sqlite')));
  assert.equal(readFileSync(join(root, sdk, 'keep'), 'utf8'), 'original');
  const killed = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import {withSetupLock} from './src/clay-lock.mjs'; withSetupLock('.build/clay-setup.sqlite', () => process.exit(42))`], {cwd: root});
  assert.equal(killed.status, 42);
  assert.match(run().stderr, /source build failed/);
});
