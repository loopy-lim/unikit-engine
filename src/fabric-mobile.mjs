import {execFileSync} from 'node:child_process';
import {constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {androidClaySDK} from './clay-android.mjs';
import {buildFabricIOS, checkFabricIOSApp} from './fabric-ios.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const file = path => lstatSync(path, {throwIfNoEntry: false})?.isFile();
const sdkHome = () => resolve(process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(homedir(), process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk'));
const invoke = (tool, args, cwd, env = process.env) => execFileSync(tool, args, {cwd, env, stdio: ['ignore', 2, 2]});

export function fabricProject(root, platform) {
  const dir = join(root, platform);
  const project = platform === 'android' ? ['settings.gradle', 'settings.gradle.kts'].find(name => file(join(dir, name)))
    : file(join(dir, 'Podfile')) && 'Podfile';
  return {runtime: 'react-native', renderer: 'clay', mounting: 'fabric', nativeProject: project ? join(dir, project) : null,
    autolinking: platform === 'android' ? 'react-native-gradle-plugin' : 'cocoapods'};
}

export function stageProject(source, destination, platform) {
  const root = realpathSync(source);
  const target = resolve(realpathSync(dirname(destination)), basename(destination));
  if (target === root || target.startsWith(root + sep) || lstatSync(target, {throwIfNoEntry: false})) {
    throw new Error('Native staging directory must be new and outside the app');
  }
  function copy(base, out) {
    cpSync(base, out, {recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true, filter(path) {
      const rel = relative(base, path);
      const name = basename(path);
      if (['.git', '.gradle', '.cxx', '.build', '.metro-cache', '.cache', 'DerivedData'].includes(name)) return false;
      if (rel === (platform === 'android' ? 'ios' : 'android') || rel === join('ios', 'Pods')) return false;
      if (name === 'build' && (rel.startsWith('android' + sep) || rel.startsWith('ios' + sep) || basename(dirname(path)) === 'android')) return false;
      if (lstatSync(path).isSymbolicLink()) {
        const link = readlinkSync(path);
        if (isAbsolute(link) || !resolve(dirname(path), link).startsWith(base + sep) || !realpathSync(path).startsWith(base + sep)) {
          throw new Error(`External project symlink cannot be staged safely: ${rel}`);
        }
      }
      return true;
    }});
  }
  copy(root, destination);
  if (!existsSync(join(destination, 'node_modules/react-native/package.json'))) {
    let parent = dirname(root);
    while (parent !== dirname(parent) && !file(join(parent, 'node_modules/react-native/package.json'))) parent = dirname(parent);
    if (!file(join(parent, 'node_modules/react-native/package.json'))) throw new Error('Missing installed React Native modules');
    copy(join(parent, 'node_modules'), join(destination, 'node_modules'));
  }
}

export function installAndroidRenderer(root) {
  const app = join(root, 'android/app');
  const main = join(app, 'src/main');
  const files = readdirSync(main, {recursive: true}).filter(path => /(?:^|[\\/])MainActivity\.(kt|java)$/.test(path));
  if (files.length !== 1) throw new Error('Expected one RN MainActivity.kt or MainActivity.java in android/app/src/main');
  const activity = join(main, files[0]);
  const code = readFileSync(activity, 'utf8');
  const kotlin = activity.endsWith('.kt');
  const declaration = kotlin ? /\bclass\s+MainActivity\s*:\s*(?:com\.facebook\.react\.)?ReactActivity\s*\(\s*\)\s*\{/g
    : /\bclass\s+MainActivity\s+extends\s+(?:com\.facebook\.react\.)?ReactActivity\s*\{/g;
  if ([...code.matchAll(declaration)].length !== 1 || /\bsetContentView\s*\(/.test(code)) {
    throw new Error('Unsupported ReactActivity content mounting; refusing to replace custom activity code');
  }
  const method = kotlin ? 'override fun setContentView(view: android.view.View?) { super.setContentView(dev.unikit.host.ClayRoot.wrap(view)) }'
    : '@Override public void setContentView(android.view.View view) { super.setContentView(dev.unikit.host.ClayRoot.wrap(view)); }';
  writeFileSync(activity, code.replace(declaration, match => `${match}\n  ${method}\n`));
  const java = join(main, 'java/dev/unikit/host');
  mkdirSync(java, {recursive: true});
  for (const name of ['MountedTree.java', 'ClayRoot.java', 'UnikitNative.java']) {
    const folder = name === 'UnikitNative.java' ? 'runtime/rust/android/java/dev/unikit/host' : 'runtime/fabric/android';
    copyFileSync(join(repo, folder, name), join(java, name), constants.COPYFILE_EXCL);
  }
  const gradle = ['build.gradle', 'build.gradle.kts'].map(name => join(app, name)).find(file);
  if (!gradle) throw new Error('Missing Android app Gradle build');
  copyFileSync(join(repo, 'runtime/fabric/android/renderer.gradle'), join(app, 'unikit-renderer.gradle'), constants.COPYFILE_EXCL);
  const apply = gradle.endsWith('.kts') ? 'apply(from = "unikit-renderer.gradle")' : 'apply from: "unikit-renderer.gradle"';
  writeFileSync(gradle, `\n${apply}\n`, {flag: 'a'});
  return main;
}

function buildAndroid({root, output, entry, id}) {
  const main = installAndroidRenderer(root);
  const {dir} = androidClaySDK();
  const sdk = sdkHome();
  const ndk = process.env.ANDROID_NDK_HOME || join(sdk, 'ndk/29.0.14206865');
  const bin = join(ndk, `toolchains/llvm/prebuilt/${process.platform}-x86_64/bin`);
  const linker = join(bin, 'aarch64-linux-android24-clang');
  const target = join(repo, '.build/fabric-android/cargo');
  const env = {...process.env, ANDROID_HOME: sdk};
  invoke('cargo', ['build', '--release', '--locked', '--no-default-features', '--features', 'renderer', '--manifest-path',
    join(repo, 'runtime/rust/android/Cargo.toml'), '--target', 'aarch64-linux-android'], repo, {...env, CARGO_TARGET_DIR: target,
    CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER: linker, CC_aarch64_linux_android: linker, AR_aarch64_linux_android: join(bin, 'llvm-ar')});
  const libs = join(main, 'jniLibs/arm64-v8a'), assets = join(main, 'assets/clay');
  mkdirSync(libs, {recursive: true});
  mkdirSync(assets, {recursive: true});
  const put = (from, to) => copyFileSync(from, join(to, basename(from)), constants.COPYFILE_EXCL);
  put(join(target, 'aarch64-linux-android/release/libunikit_android.so'), libs);
  put(join(dir, 'liblynx_clay_windowless.so'), libs);
  for (const name of ['icudtl.dat', 'UNIKIT-CHANGES']) put(join(dir, name), assets);
  for (const name of ['LYNX-LICENSE', 'LYNX-NOTICE', 'CLAY-LICENSE', 'CLAY-LICENSE.flutter']) put(join(repo, 'runtime/rust/clay', name), assets);
  writeFileSync(join(assets, 'fabric.json'), JSON.stringify({renderer: 'clay', runtime: 'react-native'}), {flag: 'wx'});
  const args = ['gradlew', '--max-workers', '6', '-PreactNativeArchitectures=arm64-v8a'];
  if (entry) env.ENTRY_FILE = entry;
  if (id) args.push(`-PunikitId=${id}`);
  invoke('bash', [...args, ':app:assembleUnikit'], join(root, 'android'), env);
  const apks = join(root, 'android/app/build/outputs/apk');
  const candidates = readdirSync(apks, {recursive: true}).filter(name => name.endsWith('.apk'));
  if (candidates.length !== 1) throw new Error(`Expected one app APK, found ${candidates.length}`);
  const apk = join(apks, candidates[0]);
  checkFabricApp('android', apk, id);
  copyFileSync(apk, output, constants.COPYFILE_EXCL);
}

export function checkFabricApp(platform, path, expectedId) {
  let id, activity;
  if (platform === 'android') {
    const entries = new Set(execFileSync('unzip', ['-Z1', path], {encoding: 'utf8', maxBuffer: 16 * 1024 * 1024}).split(/\r?\n/));
    for (const name of ['assets/clay/fabric.json', 'assets/clay/icudtl.dat', 'lib/arm64-v8a/libunikit_android.so',
      'lib/arm64-v8a/liblynx_clay_windowless.so', 'lib/arm64-v8a/libreactnative.so']) {
      if (!entries.has(name)) throw new Error(`Not an RN Fabric Clay APK: missing ${name}`);
    }
    if (entries.has('assets/unikit/worker.js') || ![...entries].some(entry => /^assets\/.+\.bundle$/.test(entry))) throw new Error('Expected a bundled React Native app, not a standalone host');
    const tools = join(sdkHome(), 'build-tools');
    const aapt = readdirSync(tools).sort((a, b) => b.localeCompare(a, 'en', {numeric: true})).map(v => join(tools, v, 'aapt2')).find(file);
    if (!aapt) throw new Error('Missing Android build-tools aapt2');
    const info = execFileSync(aapt, ['dump', 'badging', path], {encoding: 'utf8', maxBuffer: 8 * 1024 * 1024});
    id = info.match(/^package: name='([^']+)'/m)?.[1];
    activity = info.match(/^launchable-activity: name='([^']+)'/m)?.[1];
    if (!/^[\w.]+$/.test(activity ?? '') || !activity.endsWith('.MainActivity')) {
      throw new Error('Expected the mounted ReactActivity to be the Android launcher');
    }
  } else {
    id = checkFabricIOSApp(path, expectedId);
  }
  if (!/^[a-zA-Z][\w.-]+$/.test(id ?? '') || (expectedId && id !== expectedId)) throw new Error('Native application ID mismatch');
  return {id, activity};
}

export async function buildFabricApp(p, output) {
  const work = mkdtempSync(join(tmpdir(), 'unikit-fabric-'));
  try {
    const root = join(work, 'app');
    stageProject(p.root, root, p.platform);
    const options = {root, output, entry: p.entry, id: p.nativeId};
    if (p.platform === 'android') buildAndroid(options);
    else buildFabricIOS(options);
  } finally {
    rmSync(work, {recursive: true, force: true});
  }
}
