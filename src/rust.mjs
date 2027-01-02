import {execFileSync, spawn} from 'node:child_process';
import {accessSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, watch} from 'node:fs';
import {constants as osConstants, release, tmpdir} from 'node:os';
import {extname, join, sep} from 'node:path';
import {createInterface} from 'node:readline';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createContext, runInContext} from 'node:vm';
import {getHeapStatistics} from 'node:v8';
import {createPerformance} from './rust-performance.mjs';
import {createFabric} from './rust-fabric.mjs';
import {createObservers} from './rust-observers.mjs';
import {createAccess} from './rust-access.mjs';
import {desktopLinking} from './rust-linking.mjs';
import {createNetwork} from './rust-network.mjs';
import {createImages} from './rust-images.mjs';
import {clipboard} from './rust-clipboard.mjs';
import {openStorage} from './rust-storage.mjs';
import {installSwiftNodeModules} from './rust-swift.mjs';
import {viewportEnv, viewportFromEnv} from './viewport.mjs';

const init = new URL('../runtime/portable/init.js', import.meta.url);
const systems = {darwin: 'macOS', linux: 'Linux', win32: 'Windows'};
const osVersion = process.platform === 'darwin'
  ? execFileSync('/usr/bin/sw_vers', ['-productVersion'], {encoding: 'utf8'}).trim() : release();

const executable = name => name + (process.platform === 'win32' ? '.exe' : '');
const debug = fileURLToPath(new URL('../runtime/rust/target/debug/', import.meta.url));
export function rustHost(name = 'unikit-engine', dir = debug) {
  const current = join(dir, executable(name));
  const host = name === 'unikit-engine' && dir !== debug && !existsSync(current)
    ? join(dir, executable('unikit-desktop')) : current;
  try {
    accessSync(host, constants.X_OK);
    return host;
  } catch {
    if (name === 'unikit-fabric' || name === 'unikit-hermes') throw new Error('Missing Clay host: run bun run clay:hermes in the UniKit source checkout');
    if (name === 'unikit-skia') throw new Error('Missing Skia host: run bun run skia:linux in the UniKit source checkout');
    if (name === 'unikit-clay') throw new Error('Missing Clay host: run bun run clay:build in the UniKit source checkout');
    throw new Error('Missing Rust desktop host: run bun run rust:build in the UniKit source checkout');
  }
}

export function createSurface(app, code, send, onError = error => { throw error; }, options = {}) {
  let revision = 0, pending, alarm, started = false, closed = false;
  let inFlight = false, waiting, displayed, frame;
  const decoded = [];
  function flush() {
    if (inFlight || !pending || closed) return;
    inFlight = true;
    const tree = pending;
    pending = undefined;
    frame = fabric.capture();
    waiting = images.prepare(tree);
    send({type: 'commit', revision: ++revision, tree: options.mapTree ? options.mapTree(tree) : tree});
  }
  const access = options.mapTree ? createAccess(send) : undefined;
  const fabric = createFabric(tree => {
    pending = tree;
    flush();
  }, (tag, offset, animated) => {
    if (!closed) send({type: 'scrollTo', revision, tag, offset, animated});
  }, (tag, command, args) => {
    if (!closed) send({type: 'inputCommand', tag, command, args});
  }, access);
  function invoke(callback) {
    try { callback(); } catch (error) { onError(error); }
  }
  const nativeModuleProxy = {
    NativeMicrotasksCxx: {queueMicrotask: task => queueMicrotask(() => invoke(task))},
    NativeDOMCxx: fabric.dom,
    ...(access && {AccessibilityManager: access.manager}),
    Clipboard: options.clipboard ?? clipboard(),
  };
  const imageQueries = new Map();
  let nextImage = 0;
  const now = () => performance.now();
  const observers = fabric.observe(createObservers, nativeModuleProxy.NativeMicrotasksCxx.queueMicrotask, now);
  Object.assign(nativeModuleProxy, observers.modules);
  let storage;
  function store() {
    if (closed && !storage) throw new Error('Storage is closed');
    return storage ??= openStorage(options.data);
  }
  if (options.data) {
    Object.defineProperties(nativeModuleProxy, {
      SettingsManager: {get: () => store().settings},
      I18nManager: {get: () => store().i18n},
    });
  }
  const network = createNetwork(options.network ?? join(debug, executable('unikit-network')), options.assets, onError);
  const images = createImages(options.imageRoot, network.download, uri => new Promise(resolve => {
    if (closed || uri.length > 4096 || imageQueries.size >= 32) return resolve(null);
    const id = ++nextImage;
    imageQueries.set(id, resolve);
    send({type: 'imageSize', id, uri});
  }), fabric.redraw, onError);
  const envViewport = viewportFromEnv();
  const profile = options.viewport?.persona ?? envViewport.persona;
  const interfaceIdiom = options.viewport?.idiom ?? envViewport.idiom;
  const safeAreaInsets = options.viewport?.safeArea ?? envViewport.safeArea;
  const context = createContext({
    ...network.globals,
    ...fabric.globals,
    __openStorage: options.data ? () => store().module : undefined,
    console: {...console},
    nativeModuleProxy,
    nativeFabricUIManager: fabric.manager,
    nativePerformanceNow: now,
    TextEncoder, TextDecoder, atob, btoa,
    __unikitTextInput: true,
    __unikitRandomBase64: size => randomBytes(size).toString('base64'),
    __unikitOSVersion: osVersion,
    __unikitSystemName: systems[process.platform],
    ...(profile && {__unikitProfile: profile}),
    ...(interfaceIdiom && {__unikitInterfaceIdiom: interfaceIdiom}),
    ...(safeAreaInsets && {__unikitSafeAreaInsets: safeAreaInsets}),
    __unikitAnimate: options.mapTree ? ops => { if (!closed) send({type: 'animated', ops}); } : undefined,
    __unikitScheduleFrame(delay) {
      clearTimeout(alarm);
      if (closed || !Number.isFinite(delay)) return;
      alarm = setTimeout(() => invoke(() => context.__frame(now())), delay <= 0 ? 16 : Math.min(delay, 0x7fffffff));
    },
  });
  runInContext(readFileSync(init, 'utf8'), context, {filename: 'init.js'});
  if (options.swift?.runner && options.swift?.dylibs?.length) {
    installSwiftNodeModules(options.swift.runner, options.swift.dylibs, nativeModuleProxy);
  }
  Object.assign(nativeModuleProxy.LinkingManager, options.linking ?? desktopLinking());
  nativeModuleProxy.ImageLoader = images.loader;
  nativeModuleProxy.NativePerformanceCxx = createPerformance(now, nativeModuleProxy.NativeMicrotasksCxx.queueMicrotask, () => {
    const stats = getHeapStatistics();
    return {usedJSHeapSize: stats.used_heap_size, totalJSHeapSize: stats.total_heap_size, jsHeapSizeLimit: stats.heap_size_limit};
  });
  function receive(event) {
    if (closed) return;
    switch (event.type) {
      case 'access':
        access?.event(event);
        break;
      case 'animated':
        context.__unikitAnimatedEvents(event.events);
        break;
      case 'appearance':
        context.__appearance(event.dark);
        break;
      case 'size':
        if (typeof event.dark === 'boolean') context.__appearance(event.dark);
        observers.size(event.width, event.height, event.scale);
        fabric.safeArea(event.width, event.height, safeAreaInsets);
        context.__windowSize(event.width, event.height, event.scale);
        if (started) fabric.redraw();
        else {
          started = true;
          runInContext(code, context, {filename: 'app.bundle.js'});
          context.__unikitRunApplication(app);
        }
        break;
      case 'focus':
        context.__appState(event.active ? 'active' : 'inactive');
        break;
      case 'layout':
        if (event.revision !== revision || !inFlight) throw new Error('Unexpected Rust layout');
        displayed = revision;
        fabric.layout(event.boxes, decoded.splice(0).concat(event.images ?? []).filter(([tag]) => !waiting.has(tag)), event.scrolls, frame, !!pending);
        inFlight = false;
        flush();
        break;
      case 'imageReady':
        if (event.revision === displayed) fabric.imageReady(event.image);
        else if (inFlight && event.revision === revision) decoded.push(event.image);
        break;
      case 'imageSize': {
        const resolve = imageQueries.get(event.id);
        imageQueries.delete(event.id);
        resolve?.(event.width && event.height ? [event.width, event.height] : null);
        break;
      }
      case 'scroll':
        if (event.revision === displayed) fabric.scroll(event.scrolls);
        break;
      case 'clipboard': {
        const {op, serial, text} = event;
        const transfer = async () => {
          if (op === 'paste') {
            const value = await nativeModuleProxy.Clipboard.getString();
            if (typeof value !== 'string' || Buffer.byteLength(value) > 1024 * 1024) throw new Error('Invalid clipboard data');
            return value;
          }
          if (op !== 'copy' && op !== 'cut') throw new Error('Invalid clipboard operation');
          await nativeModuleProxy.Clipboard.setString(text);
        };
        const reply = (ok, value) => {
          if (!closed && op !== 'copy') send({type: 'clipboardResult', serial, ok, text: value});
        };
        transfer().then(value => reply(true, value), () => reply(false)).catch(onError);
        break;
      }
      case 'input':
        fabric.input(event.tag, event.name, event.payload);
        break;
      case 'pointer':
        if (event.revision === displayed) fabric.pointer(event, 'mouse');
        else if (inFlight && event.revision === revision) fabric.pointer(event, 'mouse', frame);
        break;
      case 'click':
        if (event.revision === displayed) fabric.click(event.tag);
        else if (inFlight && event.revision === revision) fabric.click(event.tag, frame);
        break;
      default: throw new Error('Unknown Rust window event');
    }
  }
  let closing;
  async function shutdown() {
    closed = true;
    clearTimeout(alarm);
    const errors = [];
    const attempt = step => { try { return step(); } catch (error) { errors.push(error); } };
    attempt(() => access?.close());
    attempt(() => observers.close());
    attempt(() => images.close());
    for (const resolve of imageQueries.values()) resolve(null);
    imageQueries.clear();
    attempt(() => { if (started) context.RN$stopSurface?.(1); });
    const worker = attempt(() => network.close());
    attempt(() => storage?.close());
    try { await worker; } catch (error) { errors.push(error); }
    if (errors.length) {
      const [first, ...rest] = errors;
      if (rest.length && first && Object.isExtensible(first)) first.cleanup ??= rest;
      throw first;
    }
  }
  function close() {
    return closing ??= shutdown();
  }
  return {receive, close};
}

export async function runRust(p) {
  const {bundlePortableApp} = await import('./portable-bundle.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'unikit-rust-'));
  const cancel = signal => {
    rmSync(dir, {recursive: true, force: true});
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
    process.exit(128 + osConstants.signals[signal]);
  };
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  try {
    try {
      await bundlePortableApp(p, dir, p.desktopFabric ? 'hermes' : 'jsc');
      if (p.desktopFabric) copyFileSync(init, join(dir, 'init.js'));
    } finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
    }
    await launchRust(p, dir, undefined, p.desktopFabric && p.engine === 'skia');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

const reloadExtensions = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.json', '.png', '.jpg', '.jpeg', '.gif', '.webp',
  '.bmp', '.svg', '.ttf', '.otf', '.woff', '.woff2', '.mp3', '.wav', '.m4a', '.mp4']);
const reloadIgnored = new Set(['node_modules', '.git', '.build', 'android', 'ios', 'dist', 'build', 'tmp']);
const reloadDebounce = 300;

export function watchBundle(p, dir, rebundle, log = line => console.error(line)) {
  let timer, busy = false, queued = false, closed = false;
  const watcher = watch(p.root, {recursive: true}, (_, name) => {
    if (closed || !name || name.split(sep).some(part => reloadIgnored.has(part)) || !reloadExtensions.has(extname(name))) return;
    clearTimeout(timer);
    timer = setTimeout(rebuild, reloadDebounce);
  });
  watcher.on('error', error => log(`UniKit: reload watcher failed: ${error.message}`));
  async function rebuild() {
    if (busy) {
      queued = true;
      return;
    }
    busy = true;
    const started = Date.now();
    let staging;
    try {
      staging = mkdtempSync(join(dir, '.reload-'));
      await rebundle(staging);
      const assets = join(dir, 'assets');
      const staged = join(staging, 'assets');
      const previous = join(staging, 'previous-assets');
      if (existsSync(assets)) renameSync(assets, previous);
      try {
        if (existsSync(staged)) renameSync(staged, assets);
      } catch (error) {
        if (existsSync(previous)) renameSync(previous, assets);
        throw error;
      }
      renameSync(join(staging, 'app.bundle.js'), join(dir, 'app.bundle.js'));
      log(`UniKit: reloaded app.bundle.js in ${((Date.now() - started) / 1000).toFixed(1)}s`);
    } catch (error) {
      log(`UniKit: reload failed: ${error.message}`);
    } finally {
      try { if (staging) rmSync(staging, {recursive: true, force: true}); } catch {}
      busy = false;
      if (queued && !closed) {
        queued = false;
        clearTimeout(timer);
        timer = setTimeout(rebuild, reloadDebounce);
      }
    }
  }
  return {close() {
    closed = true;
    clearTimeout(timer);
    watcher.close();
  }};
}

const grace = 3000;

async function launchHost(p, dir, host, env, watch) {
  mkdirSync(p.data, {recursive: true, mode: 0o700});
  const watcher = watch?.();
  const child = spawn(host, [p.app, dir, join(p.data, 'storage.sqlite')], {cwd: p.root, stdio: 'inherit', env});
  const forward = signal => child.kill(signal);
  process.on('SIGINT', forward);
  process.on('SIGTERM', forward);
  try {
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => {
        if (signal === 'SIGINT' || signal === 'SIGTERM') process.exitCode = 128 + osConstants.signals[signal];
        else if (code !== 0) return reject(new Error(`Fabric host exited: ${signal ?? code}`));
        resolve();
      });
    });
  } finally {
    watcher?.close();
    process.off('SIGINT', forward);
    process.off('SIGTERM', forward);
  }
}

async function launchFabric(p, dir, binaries) {
  const host = rustHost('unikit-fabric', binaries);
  rustHost('unikit-hermes', binaries);
  const sdk = (await import('./clay-sdk.mjs')).claySDK(binaries === p.pluginDir ? debug : binaries);
  return launchHost(p, dir, host, {...process.env, ...viewportEnv(p.viewport), UNIKIT_CLAY_LIBRARY: sdk.library, UNIKIT_CLAY_ICU: sdk.icu});
}

async function launchSkia(p, dir, binaries, dev) {
  const env = {...process.env, ...viewportEnv(p.viewport), UNIKIT_ENGINE_APP_DATA: p.data, ...(dev ? {UNIKIT_DEV_RELOAD: '1'} : {})};
  const rebundle = dev ? (await import('./portable-bundle.mjs')).bundlePortableApp : undefined;
  const watch = !dev ? undefined : () => watchBundle(p, dir, staging => rebundle(p, staging, 'hermes'));
  return launchHost(p, dir, rustHost('unikit-skia', binaries), env, watch);
}

export async function launchRust(p, dir, binaries = p.pluginDir ?? debug, dev = false) {
  if (p.desktopFabric) return (p.engine === 'skia' ? launchSkia : launchFabric)(p, dir, binaries, dev);
  const imageRoot = mkdtempSync(join(tmpdir(), 'unikit-images-'));
  let child, lines, signaled;
  const detach = () => { lines?.close(); child?.stdin.end(); };
  const onSignal = signal => {
    if (signaled) child?.kill('SIGKILL');
    signaled ??= signal;
    detach();
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    const clay = p.engine === 'clay';
    const host = rustHost(clay ? 'unikit-clay' : 'unikit-engine', binaries);
    const [sdkModule, treeModule] = clay ? await Promise.all([import('./clay-sdk.mjs'), import('./clay-tree.mjs')]) : [];
    if (signaled) return;
    const sdk = sdkModule?.claySDK(binaries);
    const mapTree = treeModule?.clayTree;
    const network = rustHost('unikit-network', binaries);
    const code = readFileSync(join(dir, 'app.bundle.js'), 'utf8');
    let failure;
    function fail(error) {
      failure ??= error || new Error('Rust application failed', {cause: error});
      detach();
    }
    const cleanup = error => {
      if (!failure) failure = error || new Error('Rust cleanup failed', {cause: error});
      else if (Object.isExtensible(failure)) {
        const errors = failure.cleanup ??= [];
        if (Array.isArray(errors) && Object.isExtensible(errors)) errors.push(error);
      }
    };
    const swift = p.swiftRunner && p.swiftDylibs?.length ? {runner: p.swiftRunner, dylibs: p.swiftDylibs} : undefined;
    const surface = createSurface(p.app, code, message => {
      const line = JSON.stringify(message) + '\n';
      if (Buffer.byteLength(line) > 8 * 1024 * 1024) throw new Error('Rust frame exceeds 8 MiB');
      child.stdin.write(line);
    }, fail, {data: p.data, assets: join(dir, 'assets'), network, imageRoot, mapTree, viewport: p.viewport, swift});
    child = spawn(host, [p.app, join(dir, 'assets')], {cwd: p.root, stdio: ['pipe', 'pipe', 'inherit'],
      env: {...process.env, ...viewportEnv(p.viewport), UNIKIT_IMAGE_CACHE: imageRoot,
        ...(clay && {UNIKIT_CLAY_LIBRARY: sdk.library, UNIKIT_CLAY_ICU: sdk.icu})}});
    lines = createInterface({input: child.stdout});
    const exit = new Promise(resolve => {
      child.on('error', error => { fail(error); if (!child.pid) resolve([]); });
      child.once('exit', (status, signal) => resolve([status, signal]));
    });
    const within = (promise, ms) => {
      let timer;
      return Promise.race([promise, new Promise(resolve => { timer = setTimeout(resolve, ms); })])
        .finally(() => clearTimeout(timer));
    };
    child.stdin.on('error', error => { if (error.code !== 'EPIPE') fail(error); });
    lines.on('error', fail);
    try {
      for await (const line of lines) {
        if (failure || signaled) break;
        surface.receive(JSON.parse(line));
      }
    } catch (error) {
      fail(error);
    } finally {
      detach();
      try { await surface.close(); } catch (error) { cleanup(error); }
    }
    let result = await within(exit, grace);
    for (const signal of ['SIGTERM', 'SIGKILL']) {
      if (result) break;
      child.kill(signal);
      result = await within(exit, grace);
    }
    if (!result) cleanup(new Error('Rust host failed to exit after SIGKILL'));
    if (failure) throw failure;
    if (!signaled && result[0] !== 0) throw new Error(`Rust host exited: ${result[1] ?? result[0]}`);
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    if (signaled) process.exitCode = 128 + osConstants.signals[signaled];
    const removeCache = () => rmSync(imageRoot, {recursive: true, force: true});
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      child.once('exit', removeCache);
    } else removeCache();
  }
}
