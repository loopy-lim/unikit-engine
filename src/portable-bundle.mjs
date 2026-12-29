import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {metroConfig, stageAssets} from './runtime.mjs';

const components = fileURLToPath(new URL('./rn/', import.meta.url));
const entry = join(components, 'entry.js');

export async function bundlePortableApp(p, dir, engine = 'jsc') {
  const {metro, config} = await metroConfig(p);
  const app = join(p.root, p.entry);
  const require = createRequire(app);
  const libraries = join(dirname(require.resolve('react-native/package.json')), 'Libraries');
  const overrides = new Map([
    ['Components/SafeAreaView/SafeAreaView', 'SafeAreaView'],
    ['Components/Switch/Switch', 'Switch'],
    ['Modal/Modal', 'Modal'],
    ['../src/private/components/virtualview/VirtualView', 'VirtualView'],
  ].map(([file, name]) => [join(libraries, `${file}.js`), join(components, `${name}.tsx`)]));
  const developmentImports = new Map([
    [join(libraries, 'Utilities/DevSettings.js'), '../NativeModules/specs/NativeDevSettings'],
    [join(libraries, '../src/private/devsupport/devmenu/DevMenu.js'), './specs/NativeDevMenu'],
  ]);
  config.watchFolders = [...config.watchFolders, components];
  config.resolver.useWatchman = false;
  const resolve = config.resolver.resolveRequest;
  config.resolver.resolveRequest = (context, name, platform) => {
    if (!context.dev && developmentImports.get(context.originModulePath) === name) return {type: 'empty'};
    if (context.originModulePath === entry && name === 'unikit:application') {
      return {type: 'sourceFile', filePath: app};
    }
    if (context.originModulePath === join(components, 'layers.ts') && name === 'unikit:animated') {
      return {type: 'sourceFile', filePath: join(libraries, 'Animated/AnimatedImplementation.js')};
    }
    if (context.originModulePath.startsWith(components) && name === 'unikit:fabric') {
      return {type: 'sourceFile', filePath: join(libraries, 'ReactNative/FabricUIManager.js')};
    }
    if (context.originModulePath.startsWith(components) && !name.startsWith('.')) {
      context = {...context, originModulePath: app};
    }
    const result = (resolve ?? context.resolveRequest)(context, name, platform);
    const replacement = overrides.get(result.filePath);
    return replacement ? {type: 'sourceFile', filePath: replacement} : result;
  };
  const beforeMain = config.serializer.getModulesRunBeforeMainModule;
  config.serializer.getModulesRunBeforeMainModule = () => beforeMain(p.entry);
  const run = config.serializer.getRunModuleStatement;
  config.serializer.getRunModuleStatement = (...args) =>
    `globalThis.__unikitSetupFetch?.();\n${run(...args)}`;
  const out = join(dir, 'app.bundle.js');
  const {assets} = await metro.runBuild(config, {
    entry, platform: 'ios', dev: false, minify: false, assets: true, out,
    unstable_transformProfile: engine.startsWith('hermes') ? 'hermes-stable' : 'default',
  });
  stageAssets(dir, assets);
  return out;
}
