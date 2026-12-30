import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'node:test';
import {prepareDesktopBuild} from '../src/fabric-desktop-build.mjs';

function stage(t, platform) {
  const mac = platform === 'macos';
  const app = mkdtempSync(join(tmpdir(), 'unikit build '));
  t.after(() => rmSync(app, {recursive: true, force: true}));
  function put(path, contents) {
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(path, contents);
  }
  const root = join(app, 'node_modules', `react-native-${platform}`);
  put(join(root, 'package.json'), JSON.stringify({name: `react-native-${platform}`, version: mac ? '0.83.2' : '0.85.4'}));
  put(join(app, 'node_modules/react-native/package.json'), JSON.stringify({name: 'react-native', version: mac ? '0.83.10' : '0.85.3'}));
  if (mac) {
    put(join(root, 'React/Fabric/Mounting/RCTMountingManager.mm'), `using namespace facebook::react;
- (instancetype)init
{
}
[view addSubview:rootViewDescriptor.view];
_observerCoordinator.notifyObserversMountingTransactionDidMount(transaction, surfaceTelemetry);
[rootViewDescriptor.view removeFromSuperview];`);
  } else {
    const fabric = join(root, 'Microsoft.ReactNative/Fabric');
    put(join(fabric, 'FabricUIManagerModule.cpp'), `#include "pch.h"
FabricUIManager::~FabricUIManager() {
}
m_surfaceRegistry.insert({surfaceId, {rootView}});
didMountComponentsWithRootTag(surfaceId);
auto &rootDescriptor = m_registry.componentViewDescriptorWithTag(surfaceId);`);
    put(join(fabric, 'Composition/ReactNativeIsland.cpp'), `#include "pch.h"
if (m_context.Handle().LoadingState() == winrt::Microsoft::ReactNative::LoadingState::HasError)
      return;`);
    put(join(root, 'Shared/Shared.vcxitems'), String.raw`<ClCompile Include="$(MSBuildThisFileDirectory)..\Microsoft.ReactNative\Fabric\FabricUIManagerModule.cpp"/>
<ClCompile Include="$(MSBuildThisFileDirectory)..\Microsoft.ReactNative\Fabric\Composition\ReactNativeIsland.cpp"/>`);
  }
  const archive = join(app, mac ? 'libunikit_fabric_desktop.a' : 'unikit_fabric_desktop.lib');
  put(archive, 'fixture');
  const result = prepareDesktopBuild(platform, app, archive);
  t.after(() => rmSync(dirname(result.hook), {recursive: true, force: true}));
  assert.equal(readFileSync(result.library, 'utf8'), 'fixture');
  const [manager] = result.files;
  assert.doesNotMatch(readFileSync(manager.original, 'utf8'), /unikit/i);
  const source = readFileSync(manager.replacement, 'utf8');
  assert.match(source, /UniKitFramePump.h[\s\S]*unikit_desktop_release[\s\S]*::unikit::observe[\s\S]*else ::unikit::scheduleFrames/);
  assert.match(readFileSync(result.header, 'utf8'), /UniKitDesktopSetFrameHandler/);
  assert.match(readFileSync(join(dirname(result.header), 'UniKitScene.h'), 'utf8'), /unikit_desktop_mount/);
  assert.match(readFileSync(join(dirname(result.header), 'UniKitFramePump.h'), 'utf8'), /NSApplicationWillTerminateNotification[\s\S]*unikit_desktop_end\(ticket\)/);
  return result;
}

test('RNW source build replaces both mount units and links the staged archive', t => {
  const result = stage(t, 'windows');
  const targets = readFileSync(result.hook, 'utf8');
  assert.match(targets, /ClCompile Remove=".*FabricUIManagerModule.cpp;.*ReactNativeIsland.cpp"/);
  assert.match(targets, /ClCompile Include=".*FabricUIManagerModule.cpp;.*ReactNativeIsland.cpp"/);
  assert.match(targets, /AdditionalDependencies>.*unikit_fabric_desktop.lib;.*%\(Link.AdditionalDependencies\)/);
  assert.doesNotMatch(readFileSync(result.files[1].replacement, 'utf8'), /scheduleFrames/);
});

test('macOS post_install swaps the compile reference and keeps existing linker flags', t => {
  const result = stage(t, 'macos');
  if (spawnSync('ruby', ['--version']).status !== 0) return t.skip('Ruby unavailable');
  execFileSync('ruby', ['-e', `
    require 'ostruct'
    require ARGV.first
    path = File.join(File.dirname(ARGV.first), 'Test.xcconfig')
    File.write(path, "OTHER_LDFLAGS = $(inherited) -ObjC\\n")
    file = OpenStruct.new(file_ref: OpenStruct.new(path: ARGV[1], real_path: ARGV[1]))
    config = OpenStruct.new(build_settings: {})
    target = OpenStruct.new(name: 'React-RCTFabric', source_build_phase: OpenStruct.new(files: [file]), build_configurations: [config])
    group = Object.new
    def group.new_file(path); path; end
    project = OpenStruct.new(targets: [target], main_group: group)
    aggregate = OpenStruct.new(pod_targets: [OpenStruct.new(label: target.name)], xcconfigs: {'Debug' => nil})
    aggregate.define_singleton_method(:xcconfig_path) { |name| path }
    unikit_desktop_install(OpenStruct.new(pods_project: project, aggregate_targets: [aggregate]))
    abort 'Wrong replacement source' unless File.realpath(file.file_ref) == File.realpath(ARGV[2])
    abort 'Wrong header search path' unless config.build_settings.fetch('HEADER_SEARCH_PATHS').last == %Q{"#{File.dirname(File.realpath(ARGV[1]))}"}
    abort 'Missing linker flags' unless File.read(path).include?('$(inherited) -ObjC "' + File.realpath(ARGV[3]) + '"')
  `, result.hook, result.files[0].original, result.files[0].replacement, result.library]);
});
