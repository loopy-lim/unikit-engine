import {execFileSync} from 'node:child_process';
import {copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildMobile} from './mobile.mjs';
import {CLAY_DIR, claySDK, stageClaySDK} from './clay-sdk.mjs';
import {prepareRuntime} from './runtime-setup.mjs';
import {nativePackages} from './native-packages.mjs';
import {rustraPlugins} from './rustra-plugins.mjs';
import {bundlePortableApp} from './portable-bundle.mjs';
import {digest, json, project} from './project.mjs';
import {validPackageId} from './package.mjs';
import {launchRust, runRust, rustHost} from './rust.mjs';
import {mergeViewportOptions, resolveViewport, viewportCmdExports, viewportShellExports} from './viewport.mjs';
import {compileSwiftModules, compileSwiftRunner, discoverSwiftModules} from './swift-modules.mjs';

const mobile = target => target === 'ios' || target === 'android';
const suffix = target => target === 'ios' ? '.app' : target === 'android' ? '.apk' : '';
const mobileID = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+$/;
const exists = path => lstatSync(path, {throwIfNoEntry: false});
const win = process.platform === 'win32';

const fabricLicenses = ['RN-LICENSE', 'HERMES-LICENSE', 'RUSTRA-LICENSE', 'REANIMATED-LICENSE', 'WORKLETS-LICENSE'];
const fabricStart = (binary, p, id, env = '') => `#!/bin/sh
set -eu
cd -P "$(dirname "$(readlink -f "$0")")"
case "\${XDG_DATA_HOME:-}" in /*) base=$XDG_DATA_HOME ;; *) base=$HOME/.local/share ;; esac
data="$base/unikit-desktop/${id}"
mkdir -p -m 700 "$data"
export UNIKIT_ENGINE_APP_DATA="$data"
${env}exec ./${binary} '${p.app.replaceAll("'", "'\\''")}' "$PWD" "$data/storage.sqlite"
`;

async function stageRuntime(dir, p, id) {
  const clay = p.engine === 'clay';
  if (clay) {
    const source = p.pluginDir ?? dirname(rustHost(p.desktopFabric ? 'unikit-fabric' : 'unikit-clay'));
    stageClaySDK(p.pluginDir ? CLAY_DIR : source, dir);
    for (const file of ['LYNX-LICENSE', 'LYNX-NOTICE', 'CLAY-LICENSE', 'CLAY-LICENSE.flutter']) {
      copyFileSync(new URL(`../runtime/rust/clay/${file}`, import.meta.url), join(dir, file));
    }
    if (p.desktopFabric) {
      for (const file of ['unikit-fabric', 'unikit-hermes', ...fabricLicenses]) copyFileSync(join(source, file), join(dir, file));
      if (!id) return;
      const env = viewportShellExports(p.viewport) +
        'export UNIKIT_CLAY_LIBRARY="$PWD/clay-sdk/lib/liblynx.so" UNIKIT_CLAY_ICU="$PWD/clay-sdk/data/icudtl.dat"\n';
      return writeFileSync(join(dir, 'start'), fabricStart('unikit-fabric', p, id, env), {mode: 0o755});
    }
  }
  if (p.engine === 'skia') {
    const source = p.pluginDir ?? dirname(rustHost('unikit-skia'));
    for (const file of ['unikit-skia', ...fabricLicenses, 'SKIA-LICENSE']) copyFileSync(join(source, file), join(dir, file));
    if (!id) return;
    return writeFileSync(join(dir, 'start'), fabricStart('unikit-skia', p, id, viewportShellExports(p.viewport)), {mode: 0o755});
  }
  for (const name of [clay ? 'unikit-clay' : 'unikit-engine', 'unikit-network']) {
    const source = rustHost(name);
    copyFileSync(source, join(dir, basename(source)));
  }
  const node = win ? 'node.exe' : 'node';
  const bin = dirname(process.execPath);
  const license = [join(bin, 'LICENSE'), join(bin, '../LICENSE'), join(bin, '../share/doc/node/LICENSE')].find(exists);
  const config = process.config.variables;
  const shared = Object.entries(config).some(([key, value]) => /^node_shared(?:_|$)/.test(key) && (value === true || value === 'true'));
  if (shared || config.icu_gyp_path?.includes('system-icu') || !license || !readFileSync(license, 'utf8').includes('Node.js')) {
    throw new Error('Packaging requires an official Node distribution with bundled libraries and LICENSE');
  }
  copyFileSync(license, join(dir, 'NODE-LICENSE'));
  copyFileSync(process.execPath, join(dir, node));
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'runtime/portable'), {recursive: true});
  const extra = clay ? ['clay-sdk.mjs', 'clay-tree.mjs'] : [];
  for (const file of [...extra, 'viewport.mjs', 'rust-swift.mjs', 'rust.mjs', 'rust-fabric.mjs', 'rust-observers.mjs', 'rust-access.mjs', 'rust-linking.mjs', 'rust-storage.mjs', 'rust-network.mjs', 'rust-images.mjs', 'rust-performance.mjs', 'rust-clipboard.mjs', 'rust-start.mjs']) {
    copyFileSync(new URL(file, import.meta.url), join(dir, 'src', file));
  }
  copyFileSync(new URL('../runtime/portable/init.js', import.meta.url), join(dir, 'runtime/portable/init.js'));
  if (p.swiftRunner && p.swiftDylibs?.length) {
    const swiftDir = join(dir, 'swift-modules');
    mkdirSync(swiftDir, {recursive: true});
    copyFileSync(p.swiftRunner, join(swiftDir, 'unikit-swift-runner'));
    for (const dylib of p.swiftDylibs) copyFileSync(dylib, join(swiftDir, basename(dylib)));
  }
  const standaloneEnv = viewportShellExports(p.viewport);
  const standaloneCmdEnv = viewportCmdExports(p.viewport);
  if (win) writeFileSync(join(dir, 'start.cmd'), `@echo off\r\n${standaloneCmdEnv}"%~dp0node.exe" "%~dp0src\\rust-start.mjs"\r\n`);
  else writeFileSync(join(dir, 'start'), `#!/bin/sh
set -eu
CDPATH=
file=$0
case "$file" in /*) ;; *) file=$PWD/$file ;; esac
while [ -L "$file" ]; do
  target=$(readlink "$file")
  case "$target" in /*) file=$target ;; *) file=$(dirname "$file")/$target ;; esac
done
cd -P "$(dirname "$file")"
${standaloneEnv}exec ./node ./src/rust-start.mjs
`, {mode: 0o755});
}

async function device(target, file, id, p) {
  let activity = 'dev.unikit.host.UnikitActivity';
  if (p.fabric) {
    ({id, activity} = (await import('./fabric-mobile.mjs')).checkFabricApp(target, file, p.nativeId));
  }
  const exec = (cmd, ...args) => execFileSync(cmd, args, {stdio: 'inherit', timeout: 120000});
  if (target === 'ios') {
    const sim = process.env.SIMULATOR_UDID;
    exec('xcrun', 'simctl', 'install', sim, file);
    exec('xcrun', 'simctl', 'launch', '--terminate-running-process', sim, id);
  } else {
    const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(homedir(), process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk');
    const tool = join(sdk, 'platform-tools', win ? 'adb.exe' : 'adb');
    const adb = exists(tool) ? tool : 'adb';
    const args = ['-s', process.env.ANDROID_SERIAL];
    const abi = execFileSync(adb, [...args, 'shell', 'getprop', 'ro.product.cpu.abi'], {encoding: 'utf8', timeout: 15000}).trim();
    const install = ['install', '-r'];
    if (abi !== 'arm64-v8a') {
      const translated = p.fabric && abi === 'x86_64' && /^emulator-\d+$/.test(process.env.ANDROID_SERIAL) &&
        execFileSync(adb, [...args, 'shell', 'getprop', 'ro.product.cpu.abilist'], {encoding: 'utf8', timeout: 15000}).trim().split(',').includes('arm64-v8a');
      if (!translated) throw new Error(`Expected an ARM64 Android device, got ${abi}`);
      console.error('UniKit: x86_64 emulator with ARM64 translation, not a native ARM64 device');
      install.push('--abi', 'arm64-v8a');
    }
    exec(adb, ...args, ...install, file);
    exec(adb, ...args, 'shell', 'am', 'start', '-W', '-S', '-n', `${id}/${activity}`);
  }
}

async function make(p, target, id, output, packaging) {
  if (exists(output)) throw new Error('Rust destination already exists');
  mkdirSync(dirname(output), {recursive: true});
  const staging = mkdtempSync(join(dirname(output), '.unikit-stage-'));
  const file = join(staging, `app${suffix(target)}`);
  try {
    if (p.fabric) await (await import('./fabric-mobile.mjs')).buildFabricApp(p, file);
    else if (mobile(target)) await buildMobile(p, target, file, id);
    else {
      mkdirSync(file);
      if (p.swiftModules?.length) {
        const compiled = compileSwiftModules(p.swiftModules);
        p.swiftModules = compiled;
        p.swiftRunner = compileSwiftRunner();
        p.swiftDylibs = compiled.map(mod => mod.dylib);
      }
      await bundlePortableApp(p, file, p.desktopFabric ? 'hermes' : 'jsc');
      if (p.desktopFabric) copyFileSync(new URL('../runtime/portable/init.js', import.meta.url), join(file, 'init.js'));
      if (packaging || p.pluginKey) await stageRuntime(file, p, packaging ? id : undefined);
      writeFileSync(join(file, 'runtime.json'), JSON.stringify({app: p.app, id, target, arch: process.arch, packaging, engine: p.engine,
        ...(p.viewport && {viewport: p.viewport}),
        ...(p.swiftDylibs?.length && {
          swiftModules: packaging
            ? p.swiftDylibs.map(dylib => basename(dylib))
            : p.swiftDylibs,
          swiftRunner: packaging ? 'unikit-swift-runner' : p.swiftRunner,
        }),
        ...(p.desktopFabric && packaging && target === 'linux' && {files: readdirSync(file, {recursive: true})
          .filter(path => lstatSync(join(file, path)).isFile()).sort()}),
        ...(p.desktopFabric && {runtime: 'hermes-fabric', pluginKey: p.pluginKey})}));
    }
    if (exists(output)) throw new Error('Rust destination already exists');
    renameSync(file, output);
  } finally {
    rmSync(staging, {recursive: true, force: true});
  }
}

export async function rustCommand(command, directory, values, target, host) {
  if (!mobile(target) && (!['macos', 'linux', 'windows'].includes(target) || target !== host)) {
    throw new Error(`--platform ${target} requires a matching desktop host`);
  }
  const clay = values.engine === 'clay';
  const skia = values.engine === 'skia';
  if (skia && (target !== 'linux' || process.arch !== 'x64')) throw new Error('--engine skia requires Linux x64');
  if (clay && target === 'ios' && (host !== 'macos' || !['arm64', 'x64'].includes(process.arch))) throw new Error('Clay iOS Simulator requires macOS');
  if (clay && target === 'ios' && values.standalone && process.arch !== 'arm64') throw new Error('Standalone Clay iOS Simulator requires an Apple Silicon Mac');
  if (clay && !mobile(target)) (await import('./clay-sdk.mjs')).clayHost();
  const engine = skia ? 'Skia' : clay ? 'Clay' : 'Rust';
  if (target === 'ios' && host !== 'macos') throw new Error('iOS Simulator requires macOS');
  const packaging = command === 'package';
  const fabric = clay && mobile(target) && !values.standalone;
  const allowed = ['platform', 'engine', 'entry', 'app'];
  if (!mobile(target)) allowed.push('viewport', 'fixed', 'resizable', 'profile', 'safe-area');
  if (clay && (mobile(target) || target === 'linux')) allowed.push('standalone');
  if ((clay && target === 'linux' && !values.standalone) || skia) allowed.push('rustra-plugin');
  if (command !== 'doctor' && (mobile(target) || packaging)) allowed.push('id');
  if (['build', 'package', 'run'].includes(command)) allowed.push('output');
  if (!['doctor', 'dev', 'build', 'package', 'run'].includes(command) || Object.keys(values).some(key => !allowed.includes(key)) ||
      (values.id && (values.id.length !== 1 || !validPackageId(values.id[0]))) ||
      (values.output && (values.output.length !== 1 || !values.output[0].trim())) || (packaging && (!values.output || (!fabric && !values.id)))) {
    throw new Error(`${engine}: doctor|dev|build|run|package; package requires ${fabric ? '' : '--id ID '}--output PATH`);
  }
  const desktopFabric = target === 'linux' && (skia || clay && !values.standalone);
  const p = project(directory, {...values, platform: [target], nativeBuild: fabric, desktopFabric});
  p.platform = target;
  p.arch = process.arch;
  p.viewport = mobile(target) ? null : resolveViewport(mergeViewportOptions(p.projectConfig?.values, values));
  if (clay || skia) p.engine = values.engine;
  if (desktopFabric) p.desktopFabric = true;
  if (fabric) {
    p.fabric = (await import('./fabric-mobile.mjs')).fabricProject(p.root, target);
    p.nativeId = values.id?.[0];
    if (command !== 'doctor' && command !== 'run' && !p.fabric.nativeProject) {
      throw new Error(`Missing native React Native project: ${target === 'android' ? 'android/settings.gradle[.kts]' : 'ios/Podfile'}. Use --standalone only for the comparison host.`);
    }
    if (values.app !== undefined || p.projectConfig?.values?.app !== undefined) throw new Error('React Native registers the application in its native project; --app is only available with --standalone');
  } else if (command !== 'run' || values['rustra-plugin']) {
    p.nativePackages = nativePackages(p.root, target, p.desktopFabric ? 'hermes-fabric' : p.engine);
    if (p.desktopFabric && (command === 'doctor' || values['rustra-plugin'])) rustraPlugins(p, values['rustra-plugin']);
    if (target === 'macos') {
      const swiftModules = discoverSwiftModules(p.root, 'macos');
      if (swiftModules.length) p.swiftModules = swiftModules;
    }
  }
  if (values.app !== undefined || p.projectConfig?.values?.app !== undefined) p.explicitApp = true;
  const id = values.id?.[0] ?? `dev.unikit.app${digest(p.root + '\0' + p.app).slice(0, 16)}`;
  if (mobile(target) && (!mobileID.test(id) || id.length > 180)) throw new Error('Expected a mobile reverse-DNS ID');
  let output = values.output && resolve(values.output[0]);
  if (output && !output.endsWith(suffix(target))) throw new Error(`Expected ${suffix(target)} output`);
  if (command === 'doctor') {
    const fabricHost = name => p.rustraPlugins?.length ? join(p.pluginDir ?? CLAY_DIR, name) : rustHost(name);
    const runtime = p.fabric ? {...p.fabric} : mobile(target) ? {script: fileURLToPath(new URL(`../runtime/rust/${target}/build.sh`, import.meta.url))}
      : skia ? {host: fabricHost('unikit-skia'), runtime: 'hermes-fabric', bridge: 'rustra', renderer: 'skia'}
      : p.desktopFabric ? {host: fabricHost('unikit-fabric'), hermes: fabricHost('unikit-hermes'), runtime: 'hermes-fabric', bridge: 'rustra'}
      : {host: rustHost(clay ? 'unikit-clay' : 'unikit-engine'), network: rustHost('unikit-network'), ...(clay && {runtime: 'node-standalone'})};
    if (clay) {
      if (target === 'android') runtime.sdk = (await import('./clay-android.mjs')).androidClaySDK();
      else if (target === 'ios') runtime.sdk = (await import('./clay-ios.mjs')).iosClaySDK();
      else if (p.rustraPlugins?.length) {
        runtime.hostBuilt = !!(exists(runtime.host) && exists(runtime.hermes));
        runtime.sdk = exists(join(CLAY_DIR, 'clay-sdk')) ? claySDK(CLAY_DIR) : null;
      } else runtime.sdk = claySDK(dirname(runtime.host));
    }
    if (skia && p.rustraPlugins?.length) runtime.hostBuilt = !!exists(runtime.host);
    if (runtime.script && !exists(runtime.script)) throw new Error('Missing mobile build tools');
    return console.log(JSON.stringify({...p, fabric: undefined, platform: target, engine: p.engine ?? 'rust', ...runtime}, null, 2));
  }
  if (target === 'ios' && (command === 'dev' || command === 'run') &&
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(process.env.SIMULATOR_UDID ?? '')) {
    throw new Error('Set SIMULATOR_UDID to a dedicated booted iOS simulator for dev/run');
  }
  if (target === 'android' && (command === 'dev' || command === 'run') && !process.env.ANDROID_SERIAL?.trim()) {
    throw new Error('Set ANDROID_SERIAL to a dedicated ARM64 Android device for dev/run');
  }
  if (command !== 'run') {
    if (output && exists(output)) throw new Error('Rust destination already exists');
    await prepareRuntime(target, clay, p.desktopFabric, p);
  }
  process.chdir(p.root);
  if (command === 'dev') {
    if (!mobile(target)) {
      if (p.swiftModules?.length) {
        const compiled = compileSwiftModules(p.swiftModules);
        p.swiftModules = compiled;
        p.swiftRunner = compileSwiftRunner();
        p.swiftDylibs = compiled.map(mod => mod.dylib);
      }
      return runRust(p);
    }
    const tmp = mkdtempSync(join(tmpdir(), 'unikit-run-'));
    try {
      const file = join(tmp, `app${suffix(target)}`);
      await make(p, target, id, file, false);
      await device(target, file, id, p);
    } finally { rmSync(tmp, {recursive: true, force: true}); }
    return;
  }
  const cache = join(p.cache, p.pluginKey ?? '', `${p.fabric ? 'fabric-clay' : p.desktopFabric ? `fabric-${p.engine}` : p.engine ?? 'rust'}-${target}-${process.arch}`, id);
  const current = join(cache, 'current');
  if (command === 'run') {
    if (!output) {
      if (!exists(current)) throw new Error(`No ${engine} build: run build first or pass --output`);
      const version = readFileSync(current, 'utf8');
      if (!/^build-[a-zA-Z0-9]{6}$/.test(version)) throw new Error('Invalid build reference');
      output = join(cache, version, `app${suffix(target)}`);
    }
    if (p.fabric) return device(target, output, id, p);
    if (target === 'android') {
      const entries = execFileSync('unzip', ['-Z1', output], {encoding: 'utf8'}).split(/\r?\n/);
      if (entries.includes('assets/clay/fabric.json')) throw new Error('Incompatible runtime: React Native Fabric');
      if (entries.includes('lib/arm64-v8a/liblynx_clay_windowless.so') !== clay) throw new Error('Incompatible rendering engine');
    }
    if (target === 'ios') {
      if (exists(join(output, 'main.jsbundle'))) throw new Error('Incompatible runtime: React Native Fabric');
      const library = join(output, 'Frameworks', 'libLynxClayWindowless.dylib');
      if (!!exists(library)?.isFile() !== clay) throw new Error('Incompatible rendering engine');
    }
    if (mobile(target)) return device(target, output, id, p);
    const info = json(join(output, 'runtime.json'));
    if ((info.engine ?? 'rust') !== (p.engine ?? 'rust') || (info.runtime === 'hermes-fabric') !== !!p.desktopFabric) throw new Error('Incompatible rendering engine');
    if (info.app !== p.app || info.arch !== process.arch || info.target !== target || !validPackageId(info.id)) throw new Error(`Incompatible ${engine} build`);
    if (info.pluginKey !== p.pluginKey) throw new Error('Incompatible Rustra plugins: use the same --rustra-plugin options as build');
    const effectiveViewport = p.viewport ?? info.viewport ?? null;
    const swiftProps = info.swiftModules?.length && info.swiftRunner
      ? {
          swiftRunner: info.packaging ? join(output, 'swift-modules', info.swiftRunner) : info.swiftRunner,
          swiftDylibs: info.packaging
            ? info.swiftModules.map(name => join(output, 'swift-modules', name))
            : info.swiftModules,
        }
      : {};
    if (!info.packaging) {
      if (p.pluginKey) return launchRust({...p, viewport: effectiveViewport, ...swiftProps}, output, output);
      await prepareRuntime(target, clay, p.desktopFabric, p);
      return launchRust({...p, viewport: effectiveViewport, ...swiftProps}, output);
    }
    const base = isAbsolute(process.env.XDG_DATA_HOME || '') ? process.env.XDG_DATA_HOME : join(homedir(), '.local/share');
    return launchRust({...p, viewport: effectiveViewport, ...swiftProps, data: join(base, 'unikit-desktop', info.id)}, output, output);
  }
  if (output) await make(p, target, id, output, packaging);
  else {
    mkdirSync(cache, {recursive: true});
    const version = mkdtempSync(join(cache, 'build-'));
    output = join(version, `app${suffix(target)}`);
    try {
      await make(p, target, id, output, false);
      writeFileSync(join(version, 'current'), basename(version));
      renameSync(join(version, 'current'), current);
    } catch (error) {
      rmSync(version, {recursive: true, force: true});
      throw error;
    }
  }
  console.log(output);
}
