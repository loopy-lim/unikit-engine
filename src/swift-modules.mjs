import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {basename, dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {digest, inside, json} from './project.mjs';

const engine = fileURLToPath(new URL('../', import.meta.url));
const swiftRuntime = join(engine, 'runtime/portable/swift/UniKitSwiftRuntime.swift');
const swiftCamera = join(engine, 'runtime/portable/swift/UniKitCamera.swift');
const swiftRunnerSource = join(engine, 'runtime/portable/swift/unikit-swift-runner.c');
const visionCameraAdapter = join(engine, 'src/rn/adapters/vision-camera.js');
const npmName = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/;
const validIdentifier = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const validFramework = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

const reservedModules = new Set([
  'PlatformConstants', 'Appearance', 'DeviceInfo', 'AppState', 'LinkingManager',
  'Clipboard', 'RNCClipboard', 'StatusBarManager', 'ExceptionsManager', 'ImageLoader',
  'SourceCode', 'KeyboardObserver', 'RNCAsyncStorage', 'RNAsyncStorage', 'AlertManager',
  'ActionSheetManager', 'DialogManagerAndroid', 'NativeAnimatedModule', 'BlobModule',
  'FileReaderModule', 'I18nManager', 'SettingsManager', 'AccessibilityManager',
  'RNCSafeAreaContext', 'RNGetRandomValues', 'NativeIdleCallbacksCxx', 'NativePerformanceCxx',
]);

const knownFrameworks = new Set([
  'AVFoundation', 'Foundation', 'AppKit', 'ImageIO', 'CoreMedia', 'CoreVideo',
  'CoreGraphics', 'CoreImage', 'CoreLocation', 'LocalAuthentication', 'Contacts',
  'Photos', 'UserNotifications', 'CoreBluetooth', 'WebKit', 'Metal', 'Vision',
  'Speech', 'AuthenticationServices', 'Security', 'AudioToolbox', 'CoreAudio',
]);

const builtinSwiftPackages = new Map([
  ['react-native-vision-camera', {
    module: 'UniKitCamera',
    sources: [swiftCamera],
    frameworks: ['AVFoundation', 'ImageIO'],
    packageEntry: visionCameraAdapter,
  }],
]);

function inferFrameworks(sourceText) {
  const found = new Set(['Foundation']);
  for (const match of sourceText.matchAll(/^\s*import\s+([A-Za-z][A-Za-z0-9_]*)\b/gm)) {
    if (knownFrameworks.has(match[1])) found.add(match[1]);
  }
  return [...found].sort();
}

function scanAppSwiftDir(root, dir, depth, out) {
  if (depth > 2 || !existsSync(dir)) return;
  for (const entry of readdirSync(dir, {withFileTypes: true})) {
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (['Pods', 'build', '.build', 'node_modules', 'DerivedData'].includes(entry.name)) continue;
      scanAppSwiftDir(root, join(dir, entry.name), depth + 1, out);
      continue;
    }
    if (!entry.isFile() || extname(entry.name) !== '.swift') continue;
    const full = realpathSync(join(dir, entry.name));
    inside(root, full);
    const text = readFileSync(full, 'utf8');
    if (!/\bfunc\s+unikitRegisterSwiftModule\s*\(/.test(text)) continue;
    const nameMatch = text.match(/UniKitSwiftModule\s*\(\s*name:\s*"([A-Za-z][A-Za-z0-9_]*)"\s*\)/);
    const modName = nameMatch ? nameMatch[1] : basename(entry.name, '.swift');
    if (!validIdentifier.test(modName)) continue;
    if (reservedModules.has(modName)) {
      throw new Error(`Swift module name collides with built-in native module: ${modName}`);
    }
    out.push({
      name: modName,
      kind: 'app-swift',
      module: modName,
      sources: [full],
      frameworks: inferFrameworks(text),
    });
  }
}

export function discoverSwiftModules(root, platform = process.platform === 'darwin' ? 'macos' : process.platform, arch = process.arch) {
  if (platform !== 'macos') return [];
  const realRoot = realpathSync(root);
  const manifestPath = join(realRoot, 'package.json');
  if (!existsSync(manifestPath)) return [];
  const pkg = json(manifestPath);
  const require = createRequire(manifestPath);
  const deps = {...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies};
  const platformKey = `macos-${arch}`;
  const found = [];
  const seenModules = new Set();

  for (const name of Object.keys(deps).sort()) {
    if (!npmName.test(name)) continue;
    const depPkgPath = require.resolve.paths(name)?.map(base => join(base, name, 'package.json')).find(existsSync);
    if (!depPkgPath) continue;
    const depDir = dirname(realpathSync(depPkgPath));
    const depPkg = json(depPkgPath);

    const spec = depPkg.unikitSwift;
    if (spec && typeof spec === 'object') {
      const {platforms, target = name, module: modName, sources, frameworks = ['Foundation'], packageEntry} = spec;
      if (!Array.isArray(platforms) || !platforms.includes(platformKey)) continue;
      if (typeof modName !== 'string' || !validIdentifier.test(modName) || reservedModules.has(modName) || seenModules.has(modName)) {
        throw new Error(`${name}: invalid, reserved or duplicate unikitSwift module name`);
      }
      if (!Array.isArray(sources) || !sources.length) throw new Error(`${name}: unikitSwift requires sources`);
      const resolvedSources = sources.map(rel => {
        const full = realpathSync(resolve(depDir, rel));
        inside(depDir, full);
        if (!statSync(full).isFile() || extname(full) !== '.swift') throw new Error(`${name}: invalid Swift source ${rel}`);
        return full;
      });
      if (!Array.isArray(frameworks) || !frameworks.every(fw => typeof fw === 'string' && validFramework.test(fw))) {
        throw new Error(`${name}: invalid unikitSwift frameworks`);
      }
      const entry = {
        name,
        kind: 'package-swift',
        target,
        targetDir: depDir,
        version: depPkg.version,
        module: modName,
        sources: resolvedSources,
        frameworks: [...new Set(['Foundation', ...frameworks])].sort(),
      };
      if (packageEntry !== undefined) {
        const full = realpathSync(resolve(depDir, packageEntry));
        inside(depDir, full);
        entry.packageEntry = full;
      }
      seenModules.add(modName);
      found.push(entry);
      continue;
    }

    const builtin = builtinSwiftPackages.get(name);
    if (builtin && !seenModules.has(builtin.module)) {
      seenModules.add(builtin.module);
      found.push({
        name: builtin.module,
        kind: 'builtin',
        target: name,
        targetDir: depDir,
        version: depPkg.version,
        module: builtin.module,
        sources: builtin.sources,
        frameworks: [...new Set(['Foundation', ...builtin.frameworks])].sort(),
        packageEntry: builtin.packageEntry,
      });
    }
  }

  for (const subdir of ['ios', 'unikit-swift']) {
    const appFound = [];
    scanAppSwiftDir(realRoot, join(realRoot, subdir), 0, appFound);
    for (const item of appFound) {
      if (seenModules.has(item.module)) {
        throw new Error(`Duplicate Swift module name: ${item.module}`);
      }
      seenModules.add(item.module);
      found.push(item);
    }
  }

  return found;
}

export function swiftModuleCacheKey(mod, arch = process.arch) {
  const hashes = [swiftRuntime, ...mod.sources].map(file => digest(readFileSync(file)));
  return digest(JSON.stringify([mod.module, arch, mod.frameworks, hashes]));
}

export function compileSwiftModule(mod, cacheRoot = join(engine, '.build/swift-modules'), arch = process.arch) {
  if (process.platform !== 'darwin') {
    throw new Error(`Swift module ${mod.module} requires macOS`);
  }
  const key = swiftModuleCacheKey(mod, arch);
  const dir = join(cacheRoot, key);
  const output = join(dir, `lib${mod.module}.dylib`);
  if (existsSync(output)) return output;
  mkdirSync(dir, {recursive: true});
  const tmp = join(dir, `.tmp-${process.pid}-${Date.now()}.dylib`);
  const args = [
    '-emit-library', '-O',
    '-module-name', mod.module,
    swiftRuntime, ...mod.sources,
    ...mod.frameworks.flatMap(fw => ['-framework', fw]),
    '-o', tmp,
  ];
  execFileSync('/usr/bin/swiftc', args, {stdio: 'pipe', timeout: 120000});
  renameSync(tmp, output);
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    module: mod.module,
    kind: mod.kind,
    target: mod.target ?? null,
    frameworks: mod.frameworks,
    arch,
  }, null, 2));
  return output;
}

export function compileSwiftRunner(cacheRoot = join(engine, '.build/swift-modules'), arch = process.arch) {
  if (process.platform !== 'darwin') {
    throw new Error('Swift runner requires macOS');
  }
  const key = digest(JSON.stringify(['runner', arch, digest(readFileSync(swiftRunnerSource))]));
  const dir = join(cacheRoot, key);
  const output = join(dir, 'unikit-swift-runner');
  if (existsSync(output)) return output;
  mkdirSync(dir, {recursive: true});
  const tmp = join(dir, `.tmp-${process.pid}-${Date.now()}`);
  execFileSync('/usr/bin/clang', ['-O2', swiftRunnerSource, '-o', tmp], {stdio: 'pipe', timeout: 60000});
  renameSync(tmp, output);
  return output;
}

export function compileSwiftModules(modules, cacheRoot = join(engine, '.build/swift-modules'), arch = process.arch) {
  return modules.map(mod => ({...mod, dylib: compileSwiftModule(mod, cacheRoot, arch)}));
}
