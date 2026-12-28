import {Worker, isMainThread, workerData, parentPort} from 'node:worker_threads';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const require = createRequire(import.meta.url);
export function launch(options) {
  const {addon, app, modules} = options;
  const native = require(addon);
  const entry = options.aot ? pathToFileURL(Bun.main) : new URL(import.meta.url);
  const worker = new Worker(entry, {workerData: options});
  return new Promise(resolve => {
    let stopped = false, failed = false, result = 1, deadline;
    worker.on('error', error => { console.error(error); failed = true; });
    worker.on('exit', code => {
      clearTimeout(deadline);
      resolve(code || !stopped || failed ? 1 : result);
    });
    worker.on('message', message => {
      if (message === 'stopped') stopped = true;
      if (message === 'failed') failed = true;
      if (message !== 'ready') return;
      console.log(`UniKit: Bun ${Bun.version}, Fabric worker, ${modules.length} extension(s)`);
      result = native.open(app);
      deadline = setTimeout(() => {
        console.error('Timed out closing the Bun worker');
        failed = true;
        worker.terminate();
      }, 3000).unref();
    });
  });
}

if (!isMainThread) {
  const {addon, init, bundle, app, modules, storage, update} = workerData;
  const native = require(addon);
  const afterMicrotasks = globalThis.queueMicrotask;
  const cancel = globalThis.clearTimeout;
  const defer = globalThis.setTimeout;
  let alarm, closing = false;
  globalThis.__unikitScheduleFrame = delay => {
    if (closing) return;
    if (alarm !== undefined) cancel(alarm);
    alarm = undefined;
    if (delay <= 0) native.requestFrame();
    else if (Number.isFinite(delay)) alarm = defer(native.requestFrame, Math.min(delay, 0x7fffffff));
  };
  const resolve = createRequire(join(process.cwd(), 'package.json')).resolve;
  const registry = Object.create(null);
  for (const specifier of modules) {
    const file = resolve(specifier);
    const bindings = file.endsWith('.node') ? require(file) : (await import(pathToFileURL(file).href)).default;
    if (!bindings || typeof bindings !== 'object') throw new Error(`Expected native modules from ${specifier}`);
    for (const [name, module] of Object.entries(bindings)) {
      if (!name || !module || typeof module !== 'object' || name in registry) throw new Error(`Invalid or duplicate native module: ${name}`);
      registry[name] = module;
    }
  }
  globalThis.__unikitModules = registry;
  const lifetime = new AbortController();
  const request = globalThis.fetch;
  const web = ['Headers', 'Request', 'Response', 'FormData', 'Blob', 'File', 'URL', 'URLSearchParams',
    'AbortController', 'AbortSignal', 'WebSocket', 'DOMException', 'EventTarget', 'Event'];
  const descriptors = Object.fromEntries(web.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)])
    .filter(([, descriptor]) => descriptor?.configurable));
  globalThis.__unikitRestoreWebAPIs = () => {
    Object.defineProperties(globalThis, descriptors);
    Object.defineProperty(globalThis, 'fetch', {configurable: true, writable: true, value(input, options) {
      const signal = options?.signal ?? input?.signal;
      return request(input, {...options, signal: signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal});
    }});
    delete globalThis.__unikitRestoreWebAPIs;
  };
  native.start(init, bundle, app, storage, update ?? '');
  function finish(error) {
    if (arguments.length) {
      const message = String(error).replaceAll('\0', '').slice(0, 3000) || 'Bun worker failed';
      parentPort.postMessage('failed');
      if (closing) process.stderr.write(`${message}\n`);
      native.fail(message);
      process.exitCode = 1;
    }
    if (closing) return;
    closing = true;
    if (alarm !== undefined) cancel(alarm);
    lifetime.abort();
    defer(() => {
      native.dispose();
      parentPort.postMessage('stopped');
      parentPort.close();
    }, 0);
  }
  function pump(followUp = false) {
    if (closing) return;
    try {
      const tick = native.pump();
      if (tick === false) finish();
      else if (tick && !followUp) afterMicrotasks(() => pump(true));
    } catch (error) { finish(error); }
  }
  native.listen(pump);
  process.on('uncaughtException', finish);
  process.on('unhandledRejection', finish);
  parentPort.postMessage('ready');
}
