import {existsSync, readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {json} from './project.mjs';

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
    if (!codegen && !android && !apple && !adapters.has(name)) continue;
    let adapter = adapters.get(name);
    if (adapter === 'IntlLocalize' && !existsSync(join(dir, 'dist/module/module.js'))) adapter = undefined;
    if (engine !== 'clay' && ['RNSVGSvgView', 'RNSScreen'].includes(adapter)) adapter = undefined;
    result.push({name, version: dep.version, codegen, android, apple, adapter: adapter ?? null});
  }
  return result;
}
