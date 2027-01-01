import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {compileSwiftModules, compileSwiftRunner, discoverSwiftModules} from '../src/swift-modules.mjs';
import {installSwiftNodeModules, readSwiftManifest} from '../src/rust-swift.mjs';
import {nativePackages} from '../src/native-packages.mjs';
import {createImages} from '../src/rust-images.mjs';
import {clayTree} from '../src/clay-tree.mjs';

function makeTempApp(t, deps = {}) {
  const root = mkdtempSync(join(tmpdir(), 'unikit-swift-test-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  writeFileSync(join(root, 'package.json'), JSON.stringify({name: 'swift-demo', version: '1.0.0', dependencies: deps}));
  mkdirSync(join(root, 'node_modules'), {recursive: true});
  return root;
}

test('discoverSwiftModules auto-detects react-native-vision-camera and app ios/*.swift modules on macOS', t => {
  const root = makeTempApp(t, {'react-native-vision-camera': '4.6.4'});
  const camPkg = join(root, 'node_modules/react-native-vision-camera');
  mkdirSync(camPkg, {recursive: true});
  writeFileSync(join(camPkg, 'package.json'), JSON.stringify({name: 'react-native-vision-camera', version: '4.6.4'}));
  writeFileSync(join(camPkg, 'VisionCamera.podspec'), '');

  mkdirSync(join(root, 'ios'), {recursive: true});
  writeFileSync(join(root, 'ios/CustomGreeting.swift'), `
import Foundation
import AVFoundation

public func unikitRegisterSwiftModule() -> UniKitSwiftModule {
  let mod = UniKitSwiftModule(name: "CustomGreeting")
  mod.method("greet") { args in
    let who = (args["who"] as? String) ?? "world"
    return "Hello from Swift, \\(who)!"
  }
  return mod
}
`);

  const found = discoverSwiftModules(root, 'macos', 'arm64');
  assert.equal(found.length, 2);

  const camera = found.find(m => m.module === 'UniKitCamera');
  assert.ok(camera);
  assert.equal(camera.kind, 'builtin');
  assert.equal(camera.target, 'react-native-vision-camera');
  assert.ok(camera.frameworks.includes('AVFoundation'));
  assert.ok(camera.packageEntry.endsWith('vision-camera.js'));

  const custom = found.find(m => m.module === 'CustomGreeting');
  assert.ok(custom);
  assert.equal(custom.kind, 'app-swift');
  assert.deepEqual(custom.frameworks, ['AVFoundation', 'Foundation']);

  const pkgs = nativePackages(root, 'macos', 'clay');
  assert.equal(pkgs.find(p => p.name === 'react-native-vision-camera')?.adapter, 'UniKitCamera');
  assert.deepEqual(discoverSwiftModules(root, 'linux', 'x64'), []);
});

test('discoverSwiftModules rejects path traversal and reserved module names', t => {
  const root = makeTempApp(t, {'evil-swift-pkg': '1.0.0'});
  const pkgDir = join(root, 'node_modules/evil-swift-pkg');
  mkdirSync(pkgDir, {recursive: true});
  writeFileSync(join(root, 'outside.swift'), 'public func unikitRegisterSwiftModule() {}');
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
    name: 'evil-swift-pkg',
    version: '1.0.0',
    unikitSwift: {
      platforms: [`macos-${process.arch}`],
      module: 'EvilMod',
      sources: ['../../outside.swift'],
    },
  }));
  assert.throws(() => discoverSwiftModules(root, 'macos', process.arch), /Path outside/);

  const collisionRoot = makeTempApp(t);
  mkdirSync(join(collisionRoot, 'ios'), {recursive: true});
  writeFileSync(join(collisionRoot, 'ios/PlatformConstants.swift'), `
import Foundation
public func unikitRegisterSwiftModule() -> UniKitSwiftModule {
  UniKitSwiftModule(name: "PlatformConstants")
}
`);
  assert.throws(() => discoverSwiftModules(collisionRoot, 'macos', process.arch), /collides with built-in native module/);
});

test('macOS compiles and executes real AVFoundation UniKitCamera and custom sync/async Swift module via unikit-swift-runner', {
  skip: process.platform !== 'darwin' ? 'macOS Swift runtime check' : false,
}, async t => {
  const root = makeTempApp(t, {'react-native-vision-camera': '4.6.4'});
  const camPkg = join(root, 'node_modules/react-native-vision-camera');
  mkdirSync(camPkg, {recursive: true});
  writeFileSync(join(camPkg, 'package.json'), JSON.stringify({name: 'react-native-vision-camera', version: '4.6.4'}));
  mkdirSync(join(root, 'ios'), {recursive: true});
  writeFileSync(join(root, 'ios/CustomGreeting.swift'), `
import Foundation

public func unikitRegisterSwiftModule() -> UniKitSwiftModule {
  let mod = UniKitSwiftModule(name: "CustomGreeting")
  mod.method("greet") { args in
    let who = (args["who"] as? String) ?? "world"
    return "Hello from Swift, \\(who)!"
  }
  mod.asyncMethod("asyncGreet") { args in
    let who = (args["who"] as? String) ?? "world"
    return "Async hello, \\(who)!"
  }
  mod.method("failTest") { _ in
    throw UniKitSwiftError("expected swift error")
  }
  return mod
}
`);

  const cache = join(root, 'swift-cache');
  const discovered = discoverSwiftModules(root, 'macos', process.arch);
  const compiled = compileSwiftModules(discovered, cache, process.arch);
  const cachedAgain = compileSwiftModules(discovered, cache, process.arch);
  assert.deepEqual(compiled.map(m => m.dylib), cachedAgain.map(m => m.dylib));
  for (const mod of compiled) assert.ok(existsSync(mod.dylib));

  const runner = compileSwiftRunner(cache, process.arch);
  assert.ok(existsSync(runner));

  const cameraMod = compiled.find(m => m.module === 'UniKitCamera');
  const camManifest = readSwiftManifest(runner, cameraMod.dylib);
  assert.equal(camManifest.name, 'UniKitCamera');
  assert.deepEqual(camManifest.methods, [
    'capturePhoto',
    'getAvailableCameraDevices',
    'getCameraPermissionStatus',
    'requestCameraPermission',
  ]);
  assert.deepEqual(camManifest.asyncMethods, ['capturePhoto', 'requestCameraPermission']);

  const nativeModuleProxy = {PlatformConstants: {}};
  installSwiftNodeModules(runner, compiled.map(m => m.dylib), nativeModuleProxy);

  const permission = nativeModuleProxy.UniKitCamera.getCameraPermissionStatus({});
  assert.ok(['granted', 'denied', 'not-determined', 'restricted'].includes(permission));
  const devices = nativeModuleProxy.UniKitCamera.getAvailableCameraDevices({});
  assert.ok(Array.isArray(devices));

  assert.equal(nativeModuleProxy.CustomGreeting.greet({who: 'UniKit'}), 'Hello from Swift, UniKit!');
  assert.equal(await nativeModuleProxy.CustomGreeting.asyncGreet({who: 'Async'}), 'Async hello, Async!');
  assert.throws(() => nativeModuleProxy.CustomGreeting.failTest({}), /expected swift error/);

  assert.throws(
    () => installSwiftNodeModules(runner, [cameraMod.dylib], nativeModuleProxy),
    /Duplicate native module: UniKitCamera/,
  );
});

test('inline camera dataUri is staged as unikit-image token and preserved by clayTree', async t => {
  const root = mkdtempSync(join(tmpdir(), 'unikit-inline-img-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
  const dataUri = `data:image/png;base64,${pngBase64}`;
  const images = createImages(root, async () => null, async () => [1, 1], () => {}, error => { throw error; });
  try {
    const tree = [{
      tag: 2,
      name: 'RCTImageView',
      props: {source: [{uri: dataUri}], style: {width: 40, height: 40}},
      children: [],
    }];
    images.prepare(tree);
    assert.match(tree[0].props.source[0].uri, /^unikit-image:[a-f0-9]{32}$/);
    const mapped = clayTree(tree);
    assert.equal(mapped[0].uri, tree[0].props.source[0].uri);
    const token = mapped[0].uri.slice('unikit-image:'.length);
    assert.ok(existsSync(join(root, token)));
    const measured = await images.loader.getSize(dataUri);
    assert.deepEqual(measured, [1, 1]);
    const badTree = [{
      tag: 3,
      name: 'RCTImageView',
      props: {source: [{uri: 'data:image/png;base64,A'}], style: {width: 40, height: 40}},
      children: [],
    }];
    assert.doesNotThrow(() => images.prepare(badTree));
    assert.equal(badTree[0].props.source[0].uri, 'data:image/png;base64,A');
    await assert.rejects(() => images.loader.getSize('data:image/png;base64,A'), /Unsupported or invalid image/);
  } finally {
    images.close();
  }
});
