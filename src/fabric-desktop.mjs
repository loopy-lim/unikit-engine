import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {basename, join, resolve} from 'node:path';

const windowsHeader = ['#include "pch.h"', '$&\n#include "UniKitMount.h"'];
const platforms = {
  macos: {
    version: '0.83.2', rn: '0.83.10', source: 'React/Fabric/Mounting/RCTMountingManager.mm',
    patches: [
      ['using namespace facebook::react;', '#include "UniKitMount.h"\n\nusing namespace facebook::react;'],
      ['[view addSubview:rootViewDescriptor.view];', '$&\n  ::unikit::unikit_desktop_attach((__bridge const void *)self, surfaceId);'],
      ['[rootViewDescriptor.view removeFromSuperview];', '::unikit::unikit_desktop_detach((__bridge const void *)self, surfaceId);\n  $&'],
      ['_observerCoordinator.notifyObserversMountingTransactionDidMount(transaction, surfaceTelemetry);',
        'if (!::unikit::observe((__bridge const void *)self, transaction)) RCTLogError(@"UniKit: invalid Fabric mount on %d", surfaceId);\n        $&'],
    ],
  },
  windows: {
    version: '0.85.4', rn: '0.85.3', source: 'Microsoft.ReactNative/Fabric/FabricUIManagerModule.cpp',
    patches: [
      windowsHeader,
      ['FabricUIManager::~FabricUIManager() {', '$&\n  ::unikit::unikit_desktop_release(this);'],
      ['m_surfaceRegistry.insert({surfaceId, {rootView}});', '$&\n  ::unikit::unikit_desktop_attach(this, surfaceId);'],
      ['auto &rootDescriptor = m_registry.componentViewDescriptorWithTag(surfaceId);',
        '::unikit::unikit_desktop_detach(this, surfaceId);\n  $&'],
      ['didMountComponentsWithRootTag(surfaceId);',
        'if (!::unikit::observe(this, transaction)) ::OutputDebugStringW(L"UniKit: invalid Fabric mount\\n");\n        $&'],
    ],
    island: {
      source: 'Microsoft.ReactNative/Fabric/Composition/ReactNativeIsland.cpp',
      patches: [
        windowsHeader,
        ['if (m_context.Handle().LoadingState() == winrt::Microsoft::ReactNative::LoadingState::HasError)\n      return;',
          `if (m_context.Handle().LoadingState() == winrt::Microsoft::ReactNative::LoadingState::HasError) {
      if (auto manager = ::Microsoft::ReactNative::FabricUIManager::FromProperties(
              winrt::Microsoft::ReactNative::ReactPropertyBag(m_context.Properties()))) {
        ::unikit::unikit_desktop_detach(manager.get(), static_cast<facebook::react::SurfaceId>(RootTag()));
      }
      return;
    }`],
      ],
    },
  },
};

function desktopMountSource(root, spec) {
  const original = join(root, spec.source);
  let source = readFileSync(original, 'utf8').replaceAll('\r\n', '\n');
  for (const [anchor, replacement] of spec.patches) {
    if (source.split(anchor).length !== 2) throw new Error(`Unexpected ${spec.source}: ${anchor}`);
    source = source.replace(anchor, replacement);
  }
  return {original, source};
}

export function prepareDesktopMount(platform, app) {
  if (!Object.hasOwn(platforms, platform) || !app) throw new Error('Expected macos|windows and an app directory');
  const spec = platforms[platform];
  const modules = resolve(app, 'node_modules');
  for (const [name, version] of [['react-native', spec.rn], [`react-native-${platform}`, spec.version]]) {
    const manifest = JSON.parse(readFileSync(join(modules, name, 'package.json'), 'utf8'));
    if (manifest.name !== name || manifest.version !== version) {
      throw new Error(`Desktop mount experiment requires ${name}@${version}; found ${manifest.name}@${manifest.version}`);
    }
  }
  const root = join(modules, `react-native-${platform}`);
  const sources = [desktopMountSource(root, spec)];
  if (spec.island) sources.push(desktopMountSource(root, spec.island));
  const build = resolve(import.meta.dirname, '../.build');
  mkdirSync(build, {recursive: true});
  const dir = mkdtempSync(join(build, `mount-${platform}-`));
  for (const header of ['UniKitMount.h', 'UniKitColor.h', 'UniKitScene.h']) {
    copyFileSync(new URL(`../runtime/fabric/desktop/${header}`, import.meta.url), join(dir, header));
  }
  const files = sources.map(({original, source}) => {
    const replacement = join(dir, basename(original));
    writeFileSync(replacement, source);
    return {original, replacement};
  });
  return {platform, files};
}

if (import.meta.main ?? (process.argv[1] && resolve(process.argv[1]) === import.meta.filename)) {
  console.log(JSON.stringify(prepareDesktopMount(...process.argv.slice(2)), null, 2));
}
