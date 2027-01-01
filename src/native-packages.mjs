import {existsSync, readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {json} from './project.mjs';

const linuxModules = new Map([
  ['react-native-gesture-handler', {min: '3.0.0', max: '4.0.0', adapter: 'RNGestureHandlerModule'}],
  ['react-native-svg', {min: '15.0.0', max: '16.0.0', adapter: 'RNSVGSvgView'}],
  ['react-native-screens', {min: '4.0.0', max: '5.0.0', adapter: 'RNSScreen'}],
  ['react-native-reanimated', {min: '4.0.0', max: '5.0.0', adapter: 'ReanimatedModule'}],
  ['react-native-worklets', {min: '0.14.1', max: '0.15.0', adapter: 'WorkletsModule'}],
]);

function parseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(String(value));
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ? match[4].split('.') : []];
}

function compareVersion(left, right) {
  for (let i = 0; i < 3; ++i) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  }
  if (!left[3].length || !right[3].length) return left[3].length === right[3].length ? 0 : left[3].length ? -1 : 1;
  for (let i = 0; i < Math.max(left[3].length, right[3].length); ++i) {
    if (left[3][i] === undefined) return -1;
    if (right[3][i] === undefined) return 1;
    const a = /^\d+$/.test(left[3][i]) ? Number(left[3][i]) : left[3][i];
    const b = /^\d+$/.test(right[3][i]) ? Number(right[3][i]) : right[3][i];
    if (a === b) continue;
    if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : 1;
    if (typeof a === 'number') return -1;
    if (typeof b === 'number') return 1;
    return a < b ? -1 : 1;
  }
  return 0;
}

function versionRange(pin) {
  return `>=${pin.min} <${pin.max}`;
}

function supportsVersion(version, pin) {
  const parsed = parseVersion(version);
  return parsed !== null && compareVersion(parsed, parseVersion(pin.min)) >= 0 && compareVersion(parsed, parseVersion(pin.max)) < 0;
}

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
    if (!supportsVersion(pkg.version, pin)) throw new Error(`${pkg.name}: Linux Hermes requires ${versionRange(pin)}, found ${pkg.version}`);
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

const macosSwiftAdapters = new Map([
  ['react-native-vision-camera', 'UniKitCamera'],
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
    if (!adapter && platform === 'macos') adapter = macosSwiftAdapters.get(name);
    if (adapter === 'IntlLocalize' && !existsSync(join(dir, 'dist/module/module.js'))) adapter = undefined;
    if (engine === 'hermes-fabric') {
      if (!['RNCAsyncStorage', 'RNCSafeAreaContext', 'IntlLocalize', 'RNCClipboard'].includes(adapter)) adapter = undefined;
      if (pin && supportsVersion(dep.version, pin)) adapter = pin.adapter;
      if (adapter === 'RNCAsyncStorage' && dep.version === '3.2.1') adapter = 'RNAsyncStorage';
    } else if (engine !== 'clay' && ['RNSVGSvgView', 'RNSScreen'].includes(adapter)) adapter = undefined;
    result.push({name, version: dep.version, codegen, android, apple, adapter: adapter ?? null,
      ...(pin && {requiredVersion: versionRange(pin)}),
      ...(engine === 'hermes-fabric' && {support: adapter ? 'partial' : pin ? 'version-mismatch' : 'no-adapter'})});
  }
  return result;
}
