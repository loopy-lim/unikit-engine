import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'node:test';
import {prepareDesktopMount} from '../src/fabric-desktop.mjs';

const targets = [
  ['macos', '0.83.2', '0.83.10', 'React/Fabric/Mounting/RCTMountingManager.mm', `using namespace facebook::react;
[view addSubview:rootViewDescriptor.view];
RCTPerformMountInstructions();
_observerCoordinator.notifyObserversMountingTransactionDidMount(transaction, surfaceTelemetry);
[rootViewDescriptor.view removeFromSuperview];`],
  ['windows', '0.85.4', '0.85.3', 'Microsoft.ReactNative/Fabric/FabricUIManagerModule.cpp', `#include "pch.h"
FabricUIManager::~FabricUIManager() {
  if (!m_context.UIDispatcher().HasThreadAccess()) {}
}
m_surfaceRegistry.insert({surfaceId, {rootView}});
RCTPerformMountInstructions();
didMountComponentsWithRootTag(surfaceId);
auto &rootDescriptor = m_registry.componentViewDescriptorWithTag(surfaceId);`],
];

for (const [platform, version, rn, source, contents] of targets) {
  test(`${platform}: stage after RN mounting without changing installed sources`, t => {
    const app = mkdtempSync(join(tmpdir(), 'desktop-mount-'));
    const cleanup = path => t.after(() => rmSync(path, {recursive: true, force: true}));
    cleanup(app);
    function install(name, version) {
      const dir = join(app, 'node_modules', name);
      mkdirSync(dir, {recursive: true});
      writeFileSync(join(dir, 'package.json'), JSON.stringify({name, version}));
      return dir;
    }
    const file = join(install(`react-native-${platform}`, version), source);
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, contents);
    const island = join(dirname(file), 'Composition', 'ReactNativeIsland.cpp');
    const islandSource = `#include "pch.h"
    if (m_context.Handle().LoadingState() == winrt::Microsoft::ReactNative::LoadingState::HasError)
      return;
    uiManager->stopSurface(static_cast<facebook::react::SurfaceId>(RootTag()));`.replaceAll('\n', '\r\n');
    if (platform === 'windows') {
      mkdirSync(dirname(island));
      writeFileSync(island, islandSource);
    }
    install('react-native', '0.89.1');
    assert.throws(() => prepareDesktopMount(platform, app), /requires react-native@.*found react-native@0.89.1/);
    install('react-native', rn);
    const {files} = prepareDesktopMount(platform, app);
    const [{original, replacement}] = files;
    assert.equal(files.length, platform === 'windows' ? 2 : 1);
    cleanup(dirname(replacement));
    assert.equal(original, file);
    assert.equal(readFileSync(original, 'utf8'), contents);
    const generated = readFileSync(replacement, 'utf8');
    assert.match(generated, /unikit_desktop_attach[\s\S]*RCTPerformMountInstructions[\s\S]*::unikit::observe[\s\S]*unikit_desktop_detach/);
    assert.doesNotMatch(generated, /pullTransaction|unikit-hermes/);
    if (platform === 'windows') {
      assert.match(generated, /~FabricUIManager\(\) \{\s*::unikit::unikit_desktop_release\(this\);\s*if \(!m_context/);
      assert.equal(files[1].original, island);
      assert.equal(readFileSync(island, 'utf8'), islandSource);
      const view = readFileSync(files[1].replacement, 'utf8');
      assert.match(view, /HasError\) \{[\s\S]*unikit_desktop_detach\(manager\.get\(\), static_cast<facebook::react::SurfaceId>\(RootTag\(\)\)\);\s*\}\s*return;\s*\}\s*uiManager->stopSurface/);
      assert.doesNotMatch(view, /unikit_desktop_release/);
      writeFileSync(island, islandSource.replace('HasError', 'Loading'));
      assert.throws(() => prepareDesktopMount(platform, app), /Unexpected .*ReactNativeIsland.cpp/);
    }
    assert.match(readFileSync(join(dirname(replacement), 'UniKitColor.h'), 'utf8'), /colorComponentsFromColor/);
    for (const invalid of ['', contents + contents]) {
      writeFileSync(file, invalid);
      assert.throws(() => prepareDesktopMount(platform, app), /Unexpected/);
    }
  });
}
