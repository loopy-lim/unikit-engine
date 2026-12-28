const fs = require('node:fs');
const { FB_BUNDLE_PATH: bundle, FB_STORAGE_PATH: storage, FB_METRO_URL: url, FB_METRO_KEY: key } = process.env;
const notice = globalThis.__unikitMetroNotice;
if (typeof notice !== 'function' || !Reflect.deleteProperty(globalThis, '__unikitMetroNotice')) {
  throw new Error('Cannot isolate Metro notices');
}
const HMRClient = require(process.env.FB_METRO_CLIENT);
const socket = globalThis.WebSocket;
const { URL: NativeURL, fetch: request } = globalThis;
const origin = new NativeURL(url).origin;
const endpoint = `ws://${new NativeURL(url).host}/hot?key=${key}`;
const modules = new Map();
globalThis.__unikitLoadBundle = async path => {
  const target = new NativeURL(path, origin);
  if (target.origin !== origin || !target.pathname.endsWith('.bundle')) throw new Error('Invalid Metro bundle URL');
  if (modules.has(target.href)) return modules.get(target.href);
  const loading = (async () => {
    const response = await request(target.href, { redirect: 'error', headers: { authorization: `Bearer ${key}` } });
    if (!response.ok) throw new Error(`Metro bundle failed: ${response.status}`);
    (0, eval)(await response.text());
  })();
  modules.set(target.href, loading);
  try { await loading; } catch (error) { modules.delete(target.href); throw error; }
};
const settings = `${storage}.dev-settings.json`;
const report = message => process.stderr.write(`${message}\n`);
const inspector = process.env.FB_INSPECT === '1' ? require('node:inspector') : null;
if (inspector) {
  inspector.open(0, '127.0.0.1');
  const address = inspector.url();
  if (!address) throw new Error('JS inspector unavailable in this runtime');
  report(`JS inspector: ${new NativeURL(address).host} (local processes can execute code)`);
}
let updateFailed = false;
let reloading = false;
globalThis.__unikitReload = () => {
  if (reloading) return false;
  if (updateFailed) {
    notice(true);
    return false;
  }
  const { width, height } = globalThis.nativeModuleProxy.DeviceInfo.getConstants().Dimensions.windowPhysicalPixels;
  fs.writeFileSync(`${bundle}.reload`, `${width}x${height}`, { flag: 'wx', mode: 0o600 });
  reloading = true;
  return true;
};
globalThis.__unikitSettings = (values, remove) => {
  const data = fs.existsSync(settings) ? JSON.parse(fs.readFileSync(settings, 'utf8')) : {};
  if (values === undefined) return { settings: data };
  if (remove) for (const name of values) delete data[name];
  const temp = `${settings}.${process.pid}`;
  fs.writeFileSync(temp, JSON.stringify(remove ? data : { ...data, ...values }), { mode: 0o600 });
  fs.renameSync(temp, settings);
};
if (!Reflect.deleteProperty(globalThis, 'WebSocket')) throw new Error('Cannot isolate Metro WebSocket');
(0, eval)(fs.readFileSync(bundle, 'utf8'));
if (!globalThis.__DEV__) throw new Error('Expected a development bundle');
const appSocket = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
let client;
try {
  Object.defineProperty(globalThis, 'WebSocket', {value: socket, configurable: true});
  client = new HMRClient(endpoint);
} finally {
  if (appSocket) Object.defineProperty(globalThis, 'WebSocket', appSocket);
  else delete globalThis.WebSocket;
}
const dev = globalThis.nativeModuleProxy.DevSettings;
let disconnected = false;
function fail(error) {
  if (closing || disconnected) return;
  disconnected = true;
  report(`Metro session failed: ${error}`);
  dev.metroDisconnected();
}
client.on('connection-error', () => fail('connection failed'));
client.on('bundle-registered', () => report(`Metro HMR ready pid=${process.pid}`));
client.send(JSON.stringify({ type: 'register-entrypoints', entryPoints: [url] }));
let closing = false;
let closed = false;
let deadline;
let revision = 0;
function updateError(reason) {
  if (closing || disconnected || reloading) return;
  ++revision;
  updateFailed = true;
  report(`Metro error: ${reason}`);
  notice(true);
}
client.on('error', () => updateError('update failed'));
const manifest = assets => JSON.stringify(assets.map(({ files, hash, scales, httpServerLocation }) =>
  [files, hash, scales, httpServerLocation]).sort());
const initial = manifest(JSON.parse(fs.readFileSync(`${bundle}.assets`, 'utf8')));
client.on('update', async () => {
  const current = ++revision;
  try {
    const response = await request(url.replace(/\.bundle\?/, '.assets?'), {
      redirect: 'error', headers: { authorization: `Bearer ${key}` },
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (current === revision) updateError(`asset graph ${response.status}; check images and assets/fonts`);
      return;
    }
    const next = manifest(await response.json());
    if (closing || disconnected || reloading || current !== revision) return;
    const recovering = updateFailed;
    updateFailed = false;
    if (initial !== next) {
      report('Metro assets changed; reloading');
      dev.reload();
    } else {
      client.enable();
      client.disable();
      if (recovering && !reloading) notice(false);
    }
  } catch {
    if (current === revision) fail('update processing failed');
  }
});
client.on('close', () => {
  closed = true;
  clearTimeout(deadline);
  if (!closing) fail('HMR connection lost');
});
globalThis.__unikitDrainMetro = () => {
  if (!closing) {
    closing = true;
    inspector?.close();
    client.disable();
    client.close();
    if (!closed) deadline = setTimeout(() => { deadline = null; }, 2000);
  }
  if (!closed && deadline === null) throw new Error('Metro socket close timed out');
  return closed;
};
