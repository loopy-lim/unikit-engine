import {execFileSync} from 'node:child_process';
import {createPublicKey} from 'node:crypto';
import {accessSync, chmodSync, constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {relocateMacHost, signMac} from './mac-runtime.mjs';
import {digest, json} from './project.mjs';
import {signHermesUpdate, updateKey, updates} from './updates.mjs';
import {launchWindows} from './runtime.mjs';
import {bundlePortableApp as bundleMacApp} from './portable-bundle.mjs';
import {compileSwiftModules, discoverSwiftModules} from './swift-modules.mjs';

const init = fileURLToPath(new URL('../runtime/portable/init.js', import.meta.url));
const prebuilt = fileURLToPath(new URL('../prebuilt/', import.meta.url));
const metadata = existsSync(prebuilt) ? json(join(prebuilt, 'runtime.json')) : null;

export const macEngine = metadata ? metadata.engine ?? 'jsc' : 'hermes-rustra';
const portable = fileURLToPath(new URL('../runtime/portable/', import.meta.url));

export function macHost(engine = macEngine) {
  if (metadata && engine !== macEngine) throw new Error(`--engine ${engine} requires a source build of UniKit`);
  const file = {bun: 'unikit_bun.node', jsc: 'rn-host', hermes: 'hermes-host', 'hermes-rustra': 'rustra-host'}[engine];
  if (typeof file !== 'string') throw new Error(`Unknown macOS engine: ${engine}`);
  const host = metadata ? join(prebuilt, 'MacOS', 'rn-host') : fileURLToPath(new URL(`../.build/portable/${file}`, import.meta.url));
  if (metadata) {
    const os = execFileSync('/usr/bin/sw_vers', ['-productVersion'], {encoding: 'utf8'}).trim();
    if (metadata.arch !== process.arch || os.localeCompare(metadata.minimum, 'en', {numeric: true}) < 0) {
      throw new Error(`Requires macOS ${metadata.minimum}+ ${metadata.arch}`);
    }
  }
  try {
    accessSync(host, constants.X_OK);
    return host;
  } catch {
    if (engine.startsWith('hermes')) throw new Error('Missing Hermes host: run bash runtime/portable/setup-hermes.sh');
    throw new Error(metadata ? 'Missing prebuilt macOS host: reinstall @unikit-bridge/engine' :
      'Missing macOS host: run bash runtime/portable/build-macos.sh');
  }
}

export {bundleMacApp};

export function compileHermes(dir, source) {
  const compiler = metadata ? join(prebuilt, 'hermesc') : join(portable, '../../.build/portable-js/node_modules/hermes-compiler/hermesc/osx-bin/hermesc');
  const version = execFileSync(compiler, ['-version'], {encoding: 'utf8'});
  if (!version.includes('Hermes release version: 260318099.0.9\n')) throw new Error('Expected Hermes compiler 260318099.0.9');
  const bytecode = (input, name) => {
    const out = join(dir, `${name}.hbc`);
    execFileSync(compiler, ['-O', '-emit-binary', '-out', out, input], {stdio: 'pipe', maxBuffer: 16 * 1024 * 1024});
    return out;
  };
  return [bytecode(init, 'init'), bytecode(source, 'app.bundle')];
}

export async function macos(p, engine = macEngine, modules = []) {
  const host = macHost(engine);
  if (modules.length && engine !== 'bun') throw new Error('--module requires Bun');
  const discovered = discoverSwiftModules(p.root, 'macos');
  const compiledSwift = discovered.length ? compileSwiftModules(discovered) : [];
  p.swiftModules = compiledSwift;
  const swiftEnv = compiledSwift.length
    ? {UNIKIT_SWIFT_MODULES: compiledSwift.map(mod => mod.dylib).join(':')}
    : undefined;
  const dir = mkdtempSync(join(tmpdir(), 'unikit-macos-'));
  try {
    const out = await bundleMacApp(p, dir, engine);
    if (engine === 'bun') {
      await launchWindows(p, 'bun', undefined, start => start([join(portable, 'bun.mjs'), host, init, out, p.app, ...modules], swiftEnv));
    } else {
      const args = engine === 'jsc' ? [init, out] : compileHermes(dir, out);
      await launchWindows(p, host, undefined, start => start([...args, p.app], swiftEnv));
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

function appName(p) {
  if (p.app !== p.app.trim() || /^[.]/.test(p.app) || /[/:\\\p{Cc}]/u.test(p.app) || Buffer.byteLength(p.app) > 100) {
    throw new Error('Invalid macOS app name');
  }
  return `${p.app}.app`;
}

function verify(bundle, app) {
  const info = join(bundle, 'Contents', 'Info.plist');
  if (!lstatSync(bundle, {throwIfNoEntry: false})?.isDirectory() || !existsSync(info) ||
      execFileSync('/usr/bin/plutil', ['-extract', 'UniKitApp', 'raw', '-o', '-', info], {encoding: 'utf8'}).trim() !== app) {
    throw new Error(`Expected a UniKit build at ${bundle}`);
  }
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
}

export async function runMacApp(p, output = join(p.root, 'dist'), update) {
  const bundle = join(output, appName(p));
  verify(bundle, p.app);
  if (update) {
    const path = join(bundle, 'Contents', 'Resources', 'unikit.json');
    if (!existsSync(path)) throw new Error('Build with --update-key first');
    await updates(json(path)).stage(update);
  }
  return launchWindows(p, join(bundle, 'Contents', 'MacOS', 'rn-host'), undefined, start => start([]));
}

export async function patchMacApp(p, output = join(p.root, 'dist'), version, key) {
  const bundle = join(output, appName(p));
  verify(bundle, p.app);
  const resources = join(bundle, 'Contents/Resources');
  const path = join(resources, 'unikit.json');
  const config = existsSync(path) && json(path);
  if (config.format !== 'UKHBC001') throw new Error('Build Hermes with --update-key first');
  const dir = mkdtempSync(join(tmpdir(), 'unikit-patch-'));
  try {
    const discoveredSwift = discoverSwiftModules(p.root, 'macos');
    const compiledSwift = discoveredSwift.length ? compileSwiftModules(discoveredSwift) : [];
    const swiftDir = join(bundle, 'Contents/Frameworks/SwiftModules');
    const installedSwift = existsSync(swiftDir)
      ? readdirSync(swiftDir).filter(file => file.endsWith('.dylib')).sort()
      : [];
    const expectedSwift = compiledSwift.map(mod => `lib${mod.module}.dylib`).sort();
    if (installedSwift.length !== expectedSwift.length ||
        installedSwift.some((name, idx) => name !== expectedSwift[idx]) ||
        compiledSwift.some(mod => !readFileSync(join(swiftDir, `lib${mod.module}.dylib`)).equals(readFileSync(mod.dylib)))) {
      throw new Error('Swift module changes require a new app build');
    }
    if (compiledSwift.length) p.swiftModules = compiledSwift;
    const source = await bundleMacApp(p, dir, config.engine);
    for (const file of readdirSync(dir, {recursive: true})) {
      if (!file.startsWith('assets/') || !lstatSync(join(dir, file)).isFile()) continue;
      const asset = join(resources, file);
      if (!existsSync(asset) || !readFileSync(asset).equals(readFileSync(join(dir, file)))) {
        throw new Error(`Asset changes require a new app build: ${file}`);
      }
    }
    const [, hbc] = compileHermes(dir, source);
    const bytes = signHermesUpdate(config, version, readFileSync(hbc), readFileSync(key));
    const dest = join(output, `update-${version}.ukhbc`);
    writeFileSync(dest, bytes, {flag: 'wx'});
    console.log(dest);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

function writeInfo(p, id, contents, minimum, engine, publicKey) {
  const version = /^\d+\.\d+\.\d+/.exec(json(join(p.root, 'package.json')).version)?.[0] ?? '1.0.0';
  const info = {
    CFBundleExecutable: 'rn-host', CFBundlePackageType: 'APPL', CFBundleInfoDictionaryVersion: '6.0',
    CFBundleIdentifier: id,
    CFBundleName: p.app, CFBundleDisplayName: p.app, CFBundleVersion: '1', CFBundleShortVersionString: version,
    LSMinimumSystemVersion: minimum, NSHighResolutionCapable: true, UniKitApp: p.app,
  };
  if (p.swiftModules?.some(mod => mod.module === 'UniKitCamera' || mod.frameworks?.includes('AVFoundation'))) {
    info.NSCameraUsageDescription = `${p.app} uses the camera.`;
  }
  if (p.viewport) {
    info.UniKitViewport = {
      width: p.viewport.width,
      height: p.viewport.height,
      fixed: Boolean(p.viewport.fixed),
      ...(p.viewport.persona && {persona: p.viewport.persona}),
      ...(p.viewport.idiom && {idiom: p.viewport.idiom}),
      ...(p.viewport.safeArea && {safeArea: p.viewport.safeArea}),
    };
  }
  if (publicKey && engine.startsWith('hermes')) {
    const resources = join(contents, 'Resources');
    const swiftDir = join(contents, 'Frameworks/SwiftModules');
    const swiftFiles = existsSync(swiftDir)
      ? readdirSync(swiftDir).filter(file => file.endsWith('.dylib')).sort().map(file => `Frameworks/SwiftModules/${file}`)
      : [];
    const files = ['MacOS/rn-host', 'Frameworks/libhermesvm.dylib', 'Resources/init.hbc', 'Resources/app.bundle.hbc', ...swiftFiles];
    const hashes = files.map(path => digest(readFileSync(join(contents, path))));
    const runtime = digest(JSON.stringify([engine, p.app, id, publicKey, ...swiftFiles, ...hashes]));
    const {x} = createPublicKey(publicKey).export({format: 'jwk'});
    info.UniKitUpdateKey = Buffer.from(x, 'base64url').toString('base64');
    info.UniKitRuntime = runtime;
    writeFileSync(join(resources, 'unikit.json'), JSON.stringify({app: p.app, id, engine, runtime, publicKey, format: 'UKHBC001'}));
  }
  execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', join(contents, 'Info.plist'), '-'], {input: JSON.stringify(info)});
}

function compileAot(temp, executable, resources) {
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x64';
  const compiler = fileURLToPath(new URL(`../.build/bun-aot/bun-darwin-${arch}/bun`, import.meta.url));
  if (!existsSync(compiler)) throw new Error('Run bash runtime/portable/setup-aot.sh first');
  const revision = execFileSync(compiler, ['--revision'], {encoding: 'utf8'}).trim();
  if (revision !== '1.5.0+9749a871a') throw new Error(`Expected Bun 1.5.0+9749a871a for AOT, got ${revision}`);
  const boot = readFileSync(join(resources, 'init.js'), 'utf8');
  const bundle = readFileSync(join(resources, 'app.bundle.js'), 'utf8');
  writeFileSync(join(temp, 'compiled.mjs'), `globalThis.__unikitAotInit = function () {\n${boot}\n};\nglobalThis.__unikitAotEntry = function () {\n${bundle}\n};\n`);
  writeFileSync(join(temp, 'entry.mjs'), `import './compiled.mjs';\nimport ${JSON.stringify(join(portable, 'standalone.mjs'))};\n`);
  execFileSync(compiler, ['compile', '--no-script', '--no-compile-function-source', '--aot-allow-code-from-disk',
    `--outfile=${executable}`, './entry.mjs'], {cwd: temp, maxBuffer: 16 * 1024 * 1024});
  rmSync(join(resources, 'app.bundle.js'));
  rmSync(join(resources, 'init.js'));
}

function bundleBun(host, temp, contents, p, id, publicKey, modules, aot) {
  const {app} = p;
  const resolve = createRequire(join(p.root, 'package.json')).resolve;
  const addons = { 'unikit_bun.node': host };
  const names = modules.map((name, index) => {
    const file = resolve(name);
    if (!file.endsWith('.node')) throw new Error(`Only Node-API .node files can be packaged: ${name}`);
    if (Object.values(addons).includes(file)) throw new Error(`Duplicate native library: ${name}`);
    const target = `module-${index}.node`;
    addons[target] = file;
    return target;
  });
  const executable = join(temp, 'rn-host');
  const resources = join(contents, 'Resources');
  if (aot) compileAot(temp, executable, resources);
  else execFileSync('bun', ['build', '--compile', '--bytecode', '--format=esm', '--no-compile-autoload-dotenv',
    '--no-compile-autoload-bunfig', `--outfile=${executable}`, 'standalone.mjs'], {cwd: portable});
  const metadata = relocateMacHost(executable, contents, undefined, addons);
  const files = [executable, ...Object.values(addons)];
  if (!aot) files.push(init, join(resources, 'app.bundle.js'));
  const hashes = files.map(path => digest(readFileSync(path)));
  const runtime = digest(JSON.stringify([app, id, ...hashes]));
  writeFileSync(join(resources, 'unikit.json'), JSON.stringify({app, id, runtime, publicKey, modules: names, aot}));
  return metadata;
}

export async function buildMacApp(p, output = join(p.root, 'dist'), id, packageDisk = false, options = {}) {
  const {engine = macEngine, key, modules = [], aot = false} = options;
  if (aot && engine !== 'bun') throw new Error('--aot requires Bun');
  const host = macHost(engine);
  if (modules.length && engine !== 'bun') throw new Error('--module requires Bun');
  id ??= `dev.unikit.app-${digest(p.app).slice(0, 16)}`;
  if (key && engine === 'jsc') throw new Error('--update-key requires Hermes or Bun');
  const publicKey = key && updateKey(readFileSync(key, 'utf8'));
  const name = appName(p);
  const dest = join(output, name);
  const dmg = join(output, `${p.app}.dmg`);
  const stat = file => lstatSync(file, {throwIfNoEntry: false});
  const previous = stat(dest);
  if (previous) verify(dest, p.app);
  const disk = packageDisk && stat(dmg);
  const checksum = packageDisk && stat(`${dmg}.sha256`);
  if (packageDisk) {
    if ((disk || checksum) && (!disk?.isFile() || !checksum?.isFile() || checksum.size !== 65 ||
        readFileSync(`${dmg}.sha256`, 'utf8') !== `${digest(readFileSync(dmg))}\n`)) {
      throw new Error(`Refusing to replace an unmanaged disk image: ${dmg}`);
    }
  }
  mkdirSync(output, {recursive: true});
  const temp = mkdtempSync(join(output, '.unikit-package-'));
  const volume = join(temp, 'volume');
  const bundle = join(volume, name);
  const contents = join(bundle, 'Contents');
  const resources = join(contents, 'Resources');
  let keepBackup = false;
  try {
    mkdirSync(resources, {recursive: true});
    const discoveredSwift = discoverSwiftModules(p.root, 'macos');
    const compiledSwift = discoveredSwift.length ? compileSwiftModules(discoveredSwift) : [];
    p.swiftModules = compiledSwift;
    const source = await bundleMacApp(p, resources, engine);
    if (engine.startsWith('hermes')) {
      compileHermes(resources, source);
      rmSync(source);
    } else copyFileSync(init, join(resources, 'init.js'));
    if (metadata) {
      for (const dir of ['MacOS', 'Frameworks']) cpSync(join(prebuilt, dir), join(contents, dir), {recursive: true});
      chmodSync(join(contents, 'MacOS', 'rn-host'), 0o755);
      cpSync(join(prebuilt, 'licenses'), join(resources, 'licenses'), {recursive: true});
    }
    const {minimum} = metadata ?? (engine === 'bun' ? bundleBun(host, temp, contents, p, id, publicKey, modules, aot) : relocateMacHost(host, contents));
    if (compiledSwift.length) {
      const swiftDir = join(contents, 'Frameworks', 'SwiftModules');
      mkdirSync(swiftDir, {recursive: true});
      for (const mod of compiledSwift) {
        copyFileSync(mod.dylib, join(swiftDir, `lib${mod.module}.dylib`));
      }
    }
    writeInfo(p, id, contents, minimum, engine, publicKey);
    signMac(bundle);
    verify(bundle, p.app);
    const image = join(temp, 'installer.dmg');
    if (packageDisk) {
      symlinkSync('/Applications', join(volume, 'Applications'));
      execFileSync('/usr/bin/hdiutil', ['create', '-quiet', '-fs', 'HFS+', '-format', 'UDZO', '-volname', p.app,
        '-srcfolder', volume, image]);
      execFileSync('/usr/bin/hdiutil', ['verify', '-quiet', image]);
      writeFileSync(`${image}.sha256`, `${digest(readFileSync(image))}\n`);
    }
    const outputs = [[bundle, dest, previous]];
    if (packageDisk) outputs.push([image, dmg, disk], [`${image}.sha256`, `${dmg}.sha256`, checksum]);
    const rollback = [];
    try {
      for (const [source, target, original] of outputs) {
        const current = stat(target);
        if (current?.ino !== original?.ino || current?.ctimeMs !== original?.ctimeMs) {
          throw new Error(`Output changed during build: ${target}`);
        }
        if (original) {
          const backup = `${source}.old`;
          renameSync(target, backup);
          rollback.push(() => renameSync(backup, target));
        }
        renameSync(source, target);
        rollback.push(() => renameSync(target, source));
      }
    } catch (error) {
      keepBackup = true;
      for (const undo of rollback.reverse()) undo();
      keepBackup = false;
      throw error;
    }
    console.log(`Built ${dest}`);
    if (packageDisk) console.log(`Packaged ${dmg}`);
  } finally {
    if (keepBackup) console.error(`Restore previous build from ${temp}`);
    else rmSync(temp, {recursive: true, force: true});
  }
}
