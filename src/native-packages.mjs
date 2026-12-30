import {existsSync, readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {json} from './project.mjs';

const linuxModules = new Map([
  ['react-native-gesture-handler', {version: '3.5.1', adapter: 'RNGestureHandlerModule'}],
  ['react-native-svg', {version: '15.16.2', adapter: 'RNSVGSvgView'}],
  ['react-native-screens', {version: '4.31.0', adapter: 'RNSScreen'}],
  ['react-native-reanimated', {version: '4.8.1', adapter: 'ReanimatedModule'}],
  ['react-native-worklets', {version: '0.14.1', adapter: 'WorkletsModule'}],
]);

export function checkLinuxModule(name, file) {
  const pkgName = name.split('/')[0];
  const pin = linuxModules.get(pkgName);
  if (!pin) return;
  for (let dir = file && dirname(file); dir && dir !== dirname(dir); dir = dirname(dir)) {
    const manifest = join(dir, 'package.json');
    if (!existsSync(manifest)) continue;
    const pkg = json(manifest);
    if (!pkg.name) continue;
    if (pkg.name !== pkgName) break;
    if (pkg.version !== pin.version) throw new Error(`${pkg.name}: Linux Hermes requires ${pin.version}, found ${pkg.version}`);
    return;
  }
  throw new Error(`${pkgName}: cannot verify Metro resolution for ${name}`);
}

const adapters = new Map([
  ['@react-native-async-storage/async-storage', 'RNCAsyncStorage'],
  ['react-native-safe-area-context', 'RNCSafeAreaContext'],
  ['react-native-svg', 'RNSVGSvgView'],
  ['react-native-screens', 'RNSScreen'],
  ['@react-native-clipboard/clipboard', 'RNCClipboard'],
  ['react-native-get-random-values', 'RNGetRandomValues'],
  ['react-native-localize', 'IntlLocalize'],
]);

export function nativePackages(root, platform, engine) {
  const manifest = join(root, 'package.json');
  const pkg = json(manifest);
  const require = createRequire(manifest);
  const result = [];
  for (const name of Object.keys({...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies}).sort()) {
    if (name === 'react-native' || !/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name)) continue;
    const file = require.resolve.paths(name)?.map(base => join(base, name, 'package.json')).find(existsSync);
    if (!file) continue;
    const dir = dirname(file);
    const dep = json(file);
    const codegen = dep.codegenConfig?.name;
    const android = existsSync(join(dir, 'android/build.gradle')) || existsSync(join(dir, 'android/build.gradle.kts'));
    const apple = readdirSync(dir).some(file => file.endsWith('.podspec'));
    const pin = engine === 'hermes-fabric' && linuxModules.get(name);
    if (!codegen && !android && !apple && !adapters.has(name) && !pin) continue;
    let adapter = adapters.get(name);
    if (adapter === 'IntlLocalize' && !existsSync(join(dir, 'dist/module/module.js'))) adapter = undefined;
    if (engine === 'hermes-fabric') {
      if (!['RNCAsyncStorage', 'RNCSafeAreaContext', 'IntlLocalize', 'RNCClipboard'].includes(adapter)) adapter = undefined;
      if (pin && dep.version === pin.version) adapter = pin.adapter;
      if (adapter === 'RNCAsyncStorage' && dep.version === '3.2.1') adapter = 'RNAsyncStorage';
    } else if (engine !== 'clay' && ['RNSVGSvgView', 'RNSScreen'].includes(adapter)) adapter = undefined;
    result.push({name, version: dep.version, codegen, android, apple, adapter: adapter ?? null,
      ...(pin && {requiredVersion: pin.version}),
      ...(engine === 'hermes-fabric' && {support: adapter ? 'partial' : pin ? 'version-mismatch' : 'no-adapter'})});
  }
  return result;
}
