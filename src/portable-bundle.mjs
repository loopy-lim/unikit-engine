import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {existsSync, realpathSync, unlinkSync, writeFileSync} from 'node:fs';
import {inside} from './project.mjs';
import {fileURLToPath} from 'node:url';
import {appFonts, mergeFonts, metroConfig, stageAssets} from './runtime.mjs';
import {checkLinuxModule} from './native-packages.mjs';

const components = fileURLToPath(new URL('./rn/', import.meta.url));
const entry = join(components, 'entry.js');

export async function bundlePortableApp(p, dir, engine = 'jsc') {
  const {metro, config} = await metroConfig(p);
  const app = join(p.root, p.entry);
  const require = createRequire(app);
  const libraries = join(dirname(require.resolve('react-native/package.json')), 'Libraries');
  const overrides = new Map([
    ['Components/Switch/Switch', 'Switch.tsx'],
    ['Modal/Modal', 'Modal.tsx'],
    ['../src/private/components/virtualview/VirtualView', 'VirtualView.tsx'],
    ['Image/ImageViewNativeComponent', 'ImageViewNativeComponent.js'],
    ['StyleSheet/PlatformColorValueTypes.ios', 'PlatformColorValueTypes.js'],
  ].map(([file, name]) => [join(libraries, `${file}.js`), join(components, name)]));
  const stackAdapter = join(components, 'NativeStackView.tsx');
  let stackView;
  const isNativeStackView = file => {
    if (!p.desktopFabric || !file) return false;
    const normalized = file.replaceAll('\\', '/');
    return /\/@react-navigation\/native-stack\/(?:.*\/)?views\/NativeStackView\.native\.(?:js|jsx|mjs|cjs|ts|tsx)$/.test(normalized);
  };
  if (p.nativePackages?.some(dep => dep.adapter === 'IntlLocalize')) {
    const dist = dirname(dirname(require.resolve('react-native-localize')));
    for (const format of ['module', 'commonjs']) {
      const portable = join(dist, format, 'module.js');
      if (existsSync(portable)) overrides.set(join(dist, format, 'module.native.js'), portable);
    }
  }
  const developmentImports = new Map([
    [join(libraries, 'Utilities/DevSettings.js'), '../NativeModules/specs/NativeDevSettings'],
    [join(libraries, '../src/private/devsupport/devmenu/DevMenu.js'), './specs/NativeDevMenu'],
  ]);
  config.watchFolders = [...config.watchFolders, components];
  const plugins = p.rustraPlugins?.filter(plugin => plugin.status === 'selected') ?? [];
  const swiftModules = p.swiftModules ?? [];
  const swiftWithDirs = swiftModules.filter(mod => mod.targetDir || mod.packageEntry);
  const pluginEntry = join(dir, 'plugins.js');
  if (plugins.length) {
    for (const plugin of plugins) {
      for (const {path, replacement} of plugin.bindings ?? []) overrides.set(path, replacement);
    }
    config.watchFolders.push(dir, ...plugins.map(plugin => plugin.dir));
    config.cacheVersion += `-rustra-${p.pluginKey}`;
    writeFileSync(pluginEntry, `const modules = globalThis.nativeModuleProxy;
const native = globalThis.__unikitNative;
const invoke = (name, args) => native.invokeTyped(name, args);
const invokeAsync = (name, args) => new Promise((resolve, reject) => {
  if (typeof native?.invokeTypedAsync === 'function') {
    try {
      native.invokeTypedAsync(name, args, resolve, error => reject(new Error(String(error))));
    } catch (error) {
      reject(error);
    }
    return;
  }
  try {
    resolve(invoke(name, args));
  } catch (error) {
    reject(error);
  }
});
const cancel = id => typeof native?.invokeCancel === 'function' ? native.invokeCancel(id) : false;
const on = (name, callback) => {
  if (typeof native?.onEvent !== 'function') {
    throw new Error('Unikit native event push is unavailable');
  }
  native.onEvent(name, callback);
  return () => native.offEvent?.(name);
};
const off = name => native?.offEvent?.(name);
const drainEvents = () => typeof native?.drainEvents === 'function' ? native.drainEvents() : 0;
invoke.async = invokeAsync;
invoke.cancel = cancel;
invoke.on = on;
invoke.off = off;
invoke.drainEvents = drainEvents;
const bridge = {invoke, invokeAsync, cancel, on, off, drainEvents};
${plugins.map(({module}, i) => `if ('${module}' in modules) throw new Error('Duplicate native module: ${module}');
modules.${module} = require('unikit:plugin${i}')(invoke, bridge);`).join('\n')}
require('unikit:original');
`);
  }
  if (swiftWithDirs.length) {
    const extraDirs = [...new Set(swiftWithDirs.flatMap(mod => [mod.targetDir, mod.packageEntry && dirname(mod.packageEntry)].filter(Boolean)))];
    config.watchFolders.push(...extraDirs);
  }
  config.resolver.useWatchman = false;
  const resolve = config.resolver.resolveRequest;
  config.resolver.resolveRequest = (context, name, platform) => {
    if (!context.dev && developmentImports.get(context.originModulePath) === name) return {type: 'empty'};
    if (context.originModulePath === entry && name === 'unikit:application') {
      return {type: 'sourceFile', filePath: plugins.length ? pluginEntry : app};
    }
    if (plugins.length && context.originModulePath === pluginEntry) {
      if (name === 'unikit:original') return {type: 'sourceFile', filePath: app};
      const plugin = plugins.find((_, i) => name === `unikit:plugin${i}`);
      if (plugin) return {type: 'sourceFile', filePath: plugin.adapter};
    }
    if (context.originModulePath === join(components, 'PlatformColorValueTypes.js') && name === 'unikit:parsePlatformColorArgs') {
      return {type: 'sourceFile', filePath: join(libraries, 'StyleSheet/parsePlatformColorArgs.js')};
    }
    if (context.originModulePath === join(components, 'PlatformColorValueTypes.js') && name === 'unikit:normalizeColor') {
      return {type: 'sourceFile', filePath: join(libraries, 'StyleSheet/normalizeColor.js')};
    }
    if (context.originModulePath === join(components, 'install.tsx') && name === 'unikit:assets') {
      return {type: 'sourceFile', filePath: join(libraries, 'Image/resolveAssetSource.js')};
    }
    if (context.originModulePath === join(components, 'layers.ts') && name === 'unikit:animated') {
      return {type: 'sourceFile', filePath: join(libraries, 'Animated/AnimatedImplementation.js')};
    }
    if (context.originModulePath === join(components, 'layers.ts') && name === 'unikit:style-attributes') {
      return {type: 'sourceFile', filePath: join(libraries, 'Components/View/ReactNativeStyleAttributes.js')};
    }
    if (context.originModulePath === join(components, 'layers.ts') && name === 'unikit:platform-colors') {
      return {type: 'sourceFile', filePath: join(components, 'PlatformColorValueTypes.js')};
    }
    if (context.originModulePath.startsWith(components) && name === 'unikit:fabric') {
      return {type: 'sourceFile', filePath: join(libraries, 'ReactNative/FabricUIManager.js')};
    }
    if ((name === 'react-native' || name === 'react') && plugins.some(plugin => context.originModulePath.startsWith(plugin.dir + '/'))) {
      context = {...context, originModulePath: app};
    }
    if (context.originModulePath === stackAdapter) {
      if (name === 'unikit:native-stack') return {type: 'sourceFile', filePath: stackView};
      context = {...context, originModulePath: stackView};
    } else if (context.originModulePath.startsWith(components) && !name.startsWith('.')) {
      context = {...context, originModulePath: app};
    }
    const result = (resolve ?? context.resolveRequest)(context, name, platform);
    if (isNativeStackView(result.filePath)) {
      stackView = result.filePath;
      return {type: 'sourceFile', filePath: stackAdapter};
    }
    if (p.desktopFabric) checkLinuxModule(name, result.filePath);
    for (const plugin of plugins) {
      if (plugin.scope === 'app' || (name !== plugin.target && !name.startsWith(`${plugin.target}/`))) continue;
      if (!result.filePath) throw new Error(`${plugin.name}: cannot verify Metro resolution for ${name}`);
      inside(plugin.targetDir, realpathSync(result.filePath));
      if (name === plugin.target && plugin.packageEntry) return {type: 'sourceFile', filePath: plugin.packageEntry};
    }
    for (const mod of swiftModules) {
      if (!mod.target || !mod.packageEntry || name !== mod.target) continue;
      if (mod.targetDir && result.filePath) inside(mod.targetDir, realpathSync(result.filePath));
      return {type: 'sourceFile', filePath: mod.packageEntry};
    }
    const replacement = overrides.get(result.filePath);
    return replacement ? {type: 'sourceFile', filePath: replacement} : result;
  };
  const beforeMain = config.serializer.getModulesRunBeforeMainModule;
  config.serializer.getModulesRunBeforeMainModule = () => beforeMain(p.entry);
  const run = config.serializer.getRunModuleStatement;
  const adapters = p.nativePackages?.filter(dep => !dep.plugin).map(dep => dep.adapter).filter(Boolean) ?? [];
  const link = p.nativePackages ? `globalThis.__unikitLink?.(${JSON.stringify(adapters)}, ${!!p.explicitApp});\n` : '';
  config.serializer.getRunModuleStatement = (...args) =>
    `${link}globalThis.__unikitSetupFetch?.();\n${run(...args)}`;
  const out = join(dir, 'app.bundle.js');
  const {assets} = await metro.runBuild(config, {
    entry, platform: p.platform === 'android' ? 'android' : 'ios', dev: false, minify: false, assets: true, out,
    unstable_transformProfile: engine.startsWith('hermes') ? 'hermes-stable' : 'default',
  });
  if (plugins.length) unlinkSync(pluginEntry);
  const fonts = [];
  stageAssets(dir, mergeFonts(assets, appFonts(p.root)), fonts);
  if (p.desktopFabric && fonts.length) writeFileSync(join(dir, 'assets/.unikit-fonts'), fonts.join('\0'), {flag: 'wx'});
  return out;
}
