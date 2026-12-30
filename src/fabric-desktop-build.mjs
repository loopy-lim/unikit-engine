import {copyFileSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {basename, dirname, join, resolve} from 'node:path';
import {prepareDesktopMount} from './fabric-desktop.mjs';

function replaceOnce(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw new Error(`Unexpected desktop source: ${anchor}`);
  return source.replace(anchor, () => replacement);
}

function addPump(platform, file, present) {
  const mac = platform === 'macos';
  const owner = mac ? '(__bridge const void *)self' : 'this';
  const header = '#include "UniKitMount.h"';
  const display = present ? '#define UNIKIT_PRESENT\n' : '';
  let source = replaceOnce(readFileSync(file, 'utf8'), header, `${header}\n${display}#include "UniKitFramePump.h"`);
  const statement = mac ? 'RCTLogError(@"UniKit: invalid Fabric mount on %d", surfaceId);'
    : '::OutputDebugStringW(L"UniKit: invalid Fabric mount\\n");';
  let schedule = `::unikit::scheduleFrames(${owner}, surfaceId);`;
  if (present) {
    schedule = mac ? `::unikit::scheduleFrames(${owner}, surfaceId,
            [_componentViewRegistry componentViewDescriptorWithTag:surfaceId].view);` : `{
          auto root = m_registry.componentViewDescriptorWithTag(surfaceId).view
              .as<winrt::Microsoft::ReactNative::Composition::implementation::RootComponentView>();
          if (auto island = root->ReactNativeIsland()) {
            if (auto visual = island.RootVisual()) ::unikit::scheduleFrames(this, surfaceId, m_compContext, visual);
          }
        }`;
  }
  source = replaceOnce(source, statement, `{ ${statement} }\n        else ${schedule}`);
  if (mac) {
    if (present) {
      const detach = '[rootViewDescriptor.view removeFromSuperview];';
      source = replaceOnce(source, detach, `::unikit::removeSurfaceLayer(rootViewDescriptor.view);\n  ${detach}`);
    }
    if (/^-\s*\(void\)\s*dealloc\b/m.test(source)) throw new Error('Unexpected RCTMountingManager dealloc');
    const init = '- (instancetype)init\n{';
    source = replaceOnce(source, init, `- (void)dealloc\n{\n  ::unikit::unikit_desktop_release(${owner});\n}\n\n${init}`);
  }
  writeFileSync(file, source);
}

export function prepareDesktopBuild(platform, app, archive, mode) {
  if (mode !== undefined && mode !== '--present') throw new Error('Expected --present or no display option');
  const present = mode === '--present';
  const mac = platform === 'macos';
  const library = mac ? 'libunikit_fabric_desktop.a' : 'unikit_fabric_desktop.lib';
  if (!archive || basename(archive) !== library || !statSync(archive).isFile()) throw new Error(`Expected ${library}`);
  const {files} = prepareDesktopMount(platform, app);
  const dir = dirname(files[0].replacement);
  const hook = mac ? 'UniKitDesktop.rb' : 'UniKitDesktop.targets';
  const layer = mac ? 'UniKitAppKitLayer.h' : 'UniKitCompositionLayer.h';
  try {
    addPump(platform, files[0].replacement, present);
    if (mac) writeFileSync(join(dir, 'original.json'), JSON.stringify(files[0].original));
    else {
      const rnw = resolve(app, 'node_modules/react-native-windows');
      const shared = readFileSync(join(rnw, 'Shared/Shared.vcxitems'), 'utf8');
      for (const {original} of files) {
        const path = original.slice(rnw.length).replaceAll('/', '\\');
        const anchor = `<ClCompile Include="$(MSBuildThisFileDirectory)..${path}"`;
        if (shared.split(anchor).length !== 2) throw new Error(`Unexpected Shared.vcxitems: ${anchor}`);
      }
    }
    for (const name of ['UniKitFramePump.h', 'UniKitFrames.h', layer, hook]) {
      copyFileSync(new URL(`../runtime/fabric/desktop/${name}`, import.meta.url), join(dir, name));
    }
    copyFileSync(archive, join(dir, library));
  } catch (error) {
    rmSync(dir, {recursive: true, force: true});
    throw error;
  }
  return {platform, present, files, hook: join(dir, hook), library: join(dir, library), header: join(dir, 'UniKitFrames.h'), layer: join(dir, layer)};
}

if (import.meta.main ?? (process.argv[1] && resolve(process.argv[1]) === import.meta.filename)) {
  console.log(JSON.stringify(prepareDesktopBuild(...process.argv.slice(2)), null, 2));
}
