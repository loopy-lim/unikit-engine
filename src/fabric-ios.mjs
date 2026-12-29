import {execFileSync} from 'node:child_process';
import {chmodSync, constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {basename, dirname, isAbsolute, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {IOS_CLAY_ARCH, IOS_CLAY_LIBRARY, IOS_RUST_TARGET, iosClaySDK} from './clay-ios.mjs';
import {json} from './project.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const renderer = join(repo, 'runtime/fabric/ios');
const file = path => lstatSync(path, {throwIfNoEntry: false})?.isFile();
const invoke = (tool, args, cwd, env) => execFileSync(tool, args, {cwd, env, stdio: ['ignore', 2, 2]});

export function installIOSRenderer(root, library) {
  const ios = join(root, 'ios');
  const projects = readdirSync(ios, {withFileTypes: true}).filter(item => item.isDirectory() && item.name.endsWith('.xcodeproj'));
  if (projects.length !== 1) throw new Error(`Expected one .xcodeproj in ${ios}, found ${projects.length}`);
  const scheme = basename(projects[0].name, '.xcodeproj');
  const podfile = join(ios, 'Podfile');
  const source = readFileSync(podfile, 'utf8');
  const matches = [...source.matchAll(/^[ \t]*target[ \t]+(['"])([\w .+-]+)\1[ \t]+do[ \t]*\r?$/gm)].filter(m => m[2] === scheme);
  if (matches.length !== 1 || !/^[ \t]*use_react_native!/m.test(source) || /\bpod\s*[( ]\s*['"]UniKitClay['"]/.test(source)) {
    throw new Error(`Expected an unmodified RN application target named ${scheme} in ${podfile}`);
  }
  const pod = join(ios, 'UniKitClay');
  mkdirSync(pod);
  cpSync(join(renderer, 'Sources'), join(pod, 'Sources'), {recursive: true});
  copyFileSync(library, join(pod, 'libunikit_ios_host.a'), constants.COPYFILE_EXCL);
  const spec = readFileSync(join(renderer, 'UniKitClay.podspec'), 'utf8')
    .replace('__UNIKIT_VERSION__', json(join(repo, 'package.json')).version).replace('__MIN_IOS__', '15.1');
  writeFileSync(join(pod, 'UniKitClay.podspec'), spec, {flag: 'wx'});
  const at = matches[0].index + matches[0][0].length;
  writeFileSync(podfile, `${source.slice(0, at)}\n  pod 'UniKitClay', :path => './UniKitClay'${source.slice(at)}`);
  return {ios, scheme, workspace: join(ios, `${scheme}.xcworkspace`)};
}

function plist(app, key) {
  const path = join(app, 'Info.plist');
  if (process.platform === 'darwin') return execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, path], {encoding: 'utf8'}).trim();
  return new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(readFileSync(path, 'utf8'))?.[1];
}

export function checkFabricIOSApp(app, expectedId) {
  const marker = join(app, 'clay/fabric.json');
  if (!file(marker) || !file(join(app, 'Frameworks', IOS_CLAY_LIBRARY)) || !file(join(app, 'clay/icudtl.dat')) ||
      !file(join(app, 'main.jsbundle')) || file(join(app, 'bridge.js'))) throw new Error(`Expected a bundled React Native Fabric Clay app at ${app}`);
  const info = json(marker);
  const executable = plist(app, 'CFBundleExecutable');
  if (info.renderer !== 'clay' || info.runtime !== 'react-native' || !executable || basename(executable) !== executable ||
      !file(join(app, executable)) || !readFileSync(join(app, executable)).includes('UniKitClayMountHook')) {
    throw new Error('Missing linked UniKitClay Fabric renderer');
  }
  const id = plist(app, 'CFBundleIdentifier');
  if (!/^[a-zA-Z][\w.-]+$/.test(id ?? '') || (expectedId && id !== expectedId)) throw new Error(`Native application ID mismatch: ${id}`);
  return id;
}

export function buildFabricIOS({root, output, id, entry, sdk, env = process.env}) {
  if (existsSync(output)) throw new Error(`Refusing to overwrite ${output}`);
  if (entry != null && (!entry || isAbsolute(entry) || !resolve(root, entry).startsWith(root + sep) || !file(join(root, entry)))) {
    throw new Error(`Missing entry ${entry} under ${root}`);
  }
  const react = createRequire(join(root, 'package.json')).resolve('react-native/package.json');
  if (json(react).version !== '0.89.1') throw new Error('Expected react-native 0.89.1');
  const clay = iosClaySDK(sdk);
  const cargo = env.UNIKIT_IOS_TARGET_DIR || join(repo, '.build/fabric-ios/cargo');
  invoke('cargo', ['build', '--locked', '--release', '--manifest-path', join(repo, 'runtime/rust/ios/Cargo.toml'),
    '--target', IOS_RUST_TARGET, '--no-default-features', '--features', 'renderer'], repo,
  {...env, CARGO_TARGET_DIR: cargo, IPHONEOS_DEPLOYMENT_TARGET: '15.1'});
  const {ios, scheme, workspace} = installIOSRenderer(root, join(cargo, IOS_RUST_TARGET, 'release/libunikit_ios_host.a'));
  const buildEnv = {...env, LANG: env.LANG || 'en_US.UTF-8', NODE_BINARY: env.NODE_BINARY || process.execPath};
  if (file(join(root, 'Gemfile')) || file(join(ios, 'Gemfile'))) invoke('bundle', ['exec', 'pod', 'install'], ios, buildEnv);
  else invoke('pod', ['install'], ios, buildEnv);
  const derived = join(dirname(root), 'DerivedData');
  invoke('xcodebuild', ['-workspace', workspace, '-scheme', scheme, '-configuration', 'Release', '-sdk', 'iphonesimulator',
    '-destination', 'generic/platform=iOS Simulator', '-derivedDataPath', derived, `ARCHS=${IOS_CLAY_ARCH}`, 'ONLY_ACTIVE_ARCH=NO',
    'CODE_SIGN_IDENTITY=-', 'COMPILER_INDEX_STORE_ENABLE=NO', ...(entry ? [`ENTRY_FILE=${entry}`] : []), 'build'],
  ios, {...buildEnv, FORCE_BUNDLING: '1'});
  const products = join(derived, 'Build/Products/Release-iphonesimulator');
  const apps = readdirSync(products, {withFileTypes: true}).filter(item => item.isDirectory() && item.name.endsWith('.app'));
  if (apps.length !== 1) throw new Error(`Expected one simulator app in ${products}, found ${apps.length}`);
  const app = join(products, apps[0].name);
  if (id) {
    if (existsSync(join(app, 'PlugIns'))) throw new Error('Cannot override the bundle ID of an app with extensions');
    invoke('plutil', ['-replace', 'CFBundleIdentifier', '-string', id, join(app, 'Info.plist')], ios, env);
  }
  embedIOSClay(app, clay, id, env);
  cpSync(app, output, {recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true});
}

export function embedIOSClay(app, clay, id, env = process.env) {
  const frameworks = join(app, 'Frameworks'), assets = join(app, 'clay');
  mkdirSync(frameworks, {recursive: true});
  mkdirSync(assets);
  const library = join(frameworks, IOS_CLAY_LIBRARY);
  copyFileSync(clay.library, library, constants.COPYFILE_EXCL);
  chmodSync(library, 0o755);
  for (const name of ['icudtl.dat', 'UNIKIT-CHANGES']) copyFileSync(join(clay.dir, name), join(assets, name));
  for (const name of ['LYNX-LICENSE', 'LYNX-NOTICE', 'CLAY-LICENSE', 'CLAY-LICENSE.flutter']) {
    copyFileSync(join(repo, 'runtime/rust/clay', name), join(assets, name));
  }
  writeFileSync(join(assets, 'fabric.json'), JSON.stringify({renderer: 'clay', runtime: 'react-native'}));
  checkFabricIOSApp(app, id);
  for (const path of [library, app]) {
    invoke('codesign', ['--force', '--sign', '-', path], dirname(app), env);
    invoke('codesign', ['--verify', '--strict', ...(path === app ? ['--deep'] : []), path], dirname(app), env);
  }
}
