import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {bundlePortableApp} from './portable-bundle.mjs';
import {createFabric} from './rust-fabric.mjs';
import {createObservers} from './rust-observers.mjs';
import {createPerformance} from './rust-performance.mjs';
import {mobileBytes} from './mobile-bytes.mjs';
import {networkSource} from './rust-network.mjs';
import {imageSource} from './rust-images.mjs';

function installMobile(app, system, fabricFactory, observerFactory, performanceFactory, networkFactory, imageFactory, initialize, mapTree) {
  const g = globalThis;
  const log = (...args) => g.__unikitLog(args.map(String).join(' '));
  if (!g.console) g.console = {log, info: log, warn: log, error: log, debug: log, trace: log};
  let closed = false, started = false, pending, frame, revision = 0, busy = false, query = 0;
  const queries = new Map();
  let waiting, displayed, animationFrame;
  const decoded = [];
  const storageJobs = new Map();
  const storage = {};
  for (const op of ['multiGet', 'multiSet', 'multiMerge', 'multiRemove', 'getAllKeys', 'clear']) {
    storage[op] = (...args) => {
      const callback = args.pop();
      const batch = args[0] ?? [];
      const id = ++query;
      const fail = () => {
        const error = {message: 'Storage operation failed'};
        callback(op.startsWith('multi') ? [error] : error);
      };
      if (closed || storageJobs.size >= 64) return fail();
      try {
        const json = JSON.stringify({type: 'storage', id, op, batch});
        if (json.length > 2 * 1024 * 1024) return fail();
        storageJobs.set(id, event => {
          if (!event.ok) return fail();
          if (op === 'multiGet' || op === 'getAllKeys') callback(null, event.value);
          else callback(null);
        });
        g.__unikitPost(json);
      } catch {
        storageJobs.delete(id);
        fail();
      }
    };
  }
  g.__openStorage = () => storage;
  function send(message) {
    if (!closed) g.__unikitPost(JSON.stringify(message));
  }
  function flush() {
    if (closed || busy || !pending) return;
    busy = true;
    const tree = pending;
    pending = undefined;
    frame = fabric.capture();
    waiting = images.prepare(tree);
    send({type: 'commit', revision: ++revision, tree: mapTree ? mapTree(tree) : tree});
  }
  const fabric = fabricFactory(tree => {
    pending = tree;
    flush();
  }, (tag, offset, animated) => send({type: 'scrollTo', revision, tag, offset, animated}),
  (tag, command, args) => send({type: 'inputCommand', tag, command, args}));
  g.__unikitTextInput = true;
  if (mapTree) g.__unikitAnimate = ops => send({type: 'animated', ops});
  const resolved = Promise.resolve();
  const microtask = g.queueMicrotask?.bind(g) ?? (task => resolved.then(task));
  const observers = fabric.observe(observerFactory, microtask, () => g.__unikitNow());
  g.nativeModuleProxy = {
    NativeDOMCxx: fabric.dom,
    NativeMicrotasksCxx: {queueMicrotask: microtask},
    ...observers.modules,
  };
  Object.assign(g, fabric.globals);
  g.nativeFabricUIManager = fabric.manager;
  g.nativePerformanceNow = () => g.__unikitNow();
  g.__unikitScheduleFrame = delay => {
    if (!closed) g.__unikitWake(Number.isFinite(delay) ? (delay <= 0 ? 16 : Math.min(delay, 2147483647)) : -1);
  };
  const measure = (uri, bytes) => new Promise(resolve => {
    if (closed || typeof uri !== 'string' || uri.length > 4096 || queries.size >= 32) return resolve(null);
    queries.set(++query, resolve);
    send({type: 'imageSize', id: query, uri, data: bytes?.toString('base64')});
  });
  let pollTimer, polling = false, interval = 16;
  const network = networkFactory(message => send({type: 'network', ...message}), microtask);
  const {__unikitModules: transport, __unikitAttachEmitter: attachNetwork, ...globals} = network.globals;
  const attachPlatform = g.__unikitAttachEmitter;
  Object.assign(g, globals);
  g.__unikitModules = {...g.__unikitModules, ...transport};
  g.__unikitAttachEmitter = emit => { attachNetwork(emit); attachPlatform?.(emit); };
  initialize();
  const images = imageFactory({
    kind: 'memory',
    save: () => (g.__unikitUUID?.() ?? g.crypto.randomUUID()).replaceAll('-', ''),
    remove: token => send({type: 'forgetImage', uri: `unikit-image:${token}`}),
  }, network.download, measure, fabric.redraw, error => { throw error; });
  g.nativeModuleProxy.ImageLoader = images.loader;
  g.nativeModuleProxy.NativePerformanceCxx = performanceFactory(g.nativePerformanceNow, microtask);
  const platform = g.nativeModuleProxy.PlatformConstants;
  const constants = platform.getConstants();
  platform.getConstants = () => ({...constants, systemName: system, interfaceIdiom: 'phone', osVersion: g.__unikitSystemVersion ?? '0',
    ...(system === 'Android' && {Version: g.__unikitApiLevel, Release: g.__unikitSystemVersion})});
  g.__unikitTick = () => { if (!closed) g.__frame(g.nativePerformanceNow()); };
  g.__unikitReceive = json => { if (!closed) receive(JSON.parse(json)); };
  function receive(event) {
    if (event.type === 'clay' && mapTree) {
      for (const message of event.events) receive(message);
      return;
    }
    if (event.revision === revision && event.animating && animationFrame === undefined) {
      animationFrame = g.requestAnimationFrame(() => {
        animationFrame = undefined;
        if (!busy) send({type: 'advance', revision});
      });
    }
    for (const {tag, name, payload} of event.inputs ?? []) fabric.input(tag, name, payload);
    switch (event.type) {
      case 'animation':
      case 'input': break;
      case 'network': {
        if (event.poll) polling = false;
        for (const update of event.events) network.receive(update);
        interval = event.events.length ? 16 : Math.min(100, interval * 2);
        if (!polling && network.active() && pollTimer === undefined) {
          pollTimer = g.setTimeout(() => {
            pollTimer = undefined;
            if (!network.active()) return;
            polling = true;
            send({type: 'network', op: 'poll'});
          }, interval);
        }
        break;
      }
      case 'size':
        observers.size(event.width, event.height, event.scale);
        fabric.safeArea(event.width, event.height, event.insets);
        g.__windowSize(event.width, event.height, event.scale, event.insets);
        fabric.redraw();
        break;
      case 'layout':
        if (!busy || event.revision !== revision) throw new Error('Unexpected mobile layout');
        displayed = revision;
        fabric.layout(event.boxes, decoded.splice(0).concat(event.images ?? []).filter(([tag]) => !waiting.has(tag)), event.scrolls, frame, !!pending);
        busy = false;
        flush();
        break;
      case 'animated': g.__unikitAnimatedEvents(event.events); break;
      case 'appearance': g.__appearance(event.dark); break;
      case 'focus': g.__appState(event.active ? 'active' : 'inactive'); break;
      case 'pointer':
        if (event.revision === displayed) fabric.pointer(event, 'touch');
        else if (busy && event.revision === revision) fabric.pointer(event, 'touch', frame);
        break;
      case 'click':
        if (event.revision === displayed) fabric.click(event.tag);
        else if (busy && event.revision === revision) fabric.click(event.tag, frame);
        break;
      case 'scroll': if (event.revision === displayed) fabric.scroll(event.scrolls); break;
      case 'storage': {
        const resolve = storageJobs.get(event.id);
        storageJobs.delete(event.id);
        resolve?.(event);
        break;
      }
      case 'imageReady':
        if (event.revision === displayed) fabric.imageReady(event.image);
        else if (busy && event.revision === revision) decoded.push(event.image);
        break;
      case 'imageSize': {
        const resolve = queries.get(event.id);
        queries.delete(event.id);
        resolve?.(event.width && event.height ? [event.width, event.height] : null);
        break;
      }
      default: throw new Error('Unknown mobile event');
    }
  }
  g.__unikitStart = (width, height, scale, insets) => {
    if (closed || started) throw new Error('Mobile surface already started');
    started = true;
    observers.size(width, height, scale);
    fabric.safeArea(width, height, insets);
    g.__windowSize(width, height, scale, insets);
    g.__unikitLoadApp();
    g.__unikitRunApplication(app);
  };
  g.__unikitClose = () => {
    if (closed) return;
    closed = true;
    g.clearTimeout(pollTimer);
    if (animationFrame !== undefined) g.cancelAnimationFrame(animationFrame);
    observers.close();
    images.close();
    network.close();
    for (const resolve of queries.values()) resolve(null);
    queries.clear();
    storageJobs.clear();
    g.__unikitWake(-1);
    if (started) g.RN$stopSurface?.(1);
  };
}

export function mobileBridge(app, platform, engine) {
  const init = readFileSync(new URL('../runtime/portable/init.js', import.meta.url), 'utf8');
  const system = platform === 'ios' ? 'iOS' : 'Android';
  const mapper = engine === 'clay' ? `(function ({Buffer}) {\n${readFileSync(new URL('./clay-tree.mjs', import.meta.url), 'utf8').replace('export function clayTree', 'function clayTree')}\nreturn clayTree; })(bytes)` : 'undefined';
  return `(() => { const bytes = (${mobileBytes})(globalThis); (${installMobile})(${JSON.stringify(app)}, ${JSON.stringify(system)}, ${createFabric}, ${createObservers}, ${createPerformance}, (${networkSource()})(bytes), ${imageSource()}, function () {\n${init}\n}, ${mapper}); })();\n`;
}

export async function bundleMobile(p, platform, dir) {
  mkdirSync(dir, {recursive: true});
  await bundlePortableApp({...p, platform}, dir);
  writeFileSync(join(dir, 'bridge.js'), mobileBridge(p.app, platform, p.engine), {flag: 'wx'});
  if (p.engine === 'clay') writeFileSync(join(dir, 'clay.enabled'), '', {flag: 'wx'});
  if (platform === 'android') writeFileSync(join(dir, 'network.enabled'), '', {flag: 'wx'});
}

export async function buildMobile(p, platform, output, id) {
  if (!['ios', 'android'].includes(platform)) throw new Error('Unsupported mobile platform');
  if (!/^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+$/.test(id) || id.length > 180) throw new Error('Expected a reverse-DNS app ID');
  const script = fileURLToPath(new URL(`../runtime/rust/${platform}/build.sh`, import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'unikit-mobile-'));
  try {
    await bundleMobile(p, platform, dir);
    execFileSync('bash', [script, dir, output, id], {stdio: 'inherit'});
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}
