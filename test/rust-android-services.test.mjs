import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createContext, runInContext} from 'node:vm';
import {mobileBridge} from '../src/mobile.mjs';

const android = new URL('../runtime/rust/android/', import.meta.url);
const web = name => readFileSync(new URL(`web/${name}`, android), 'utf8');
// vm-realm objects have their own prototypes; compare by structure.
const plain = value => JSON.parse(JSON.stringify(value));
const names = ['ToastAndroid', 'Vibration', 'ShareModule', 'AccessibilityInfo', 'Clipboard'];
const jsc = {
  __unikitEncode: text => Buffer.from(text).toString('base64'),
  __unikitDecode: encoded => Buffer.from(encoded, 'base64').toString('utf8'),
  __unikitByteLength: text => Buffer.byteLength(text),
  __unikitUUID: () => crypto.randomUUID(),
};

function servicesContext() {
  const requests = [];
  const g = createContext({__unikitService: message => requests.push(message)});
  runInContext(web('services.js'), g);
  return {g, requests, reply: message => g.__unikitServiceResult(JSON.stringify(message))};
}

// Runs the real worker.js with the real mobile bridge, standing in for importScripts and the
// main thread; `deliver` plays the relay sending a message to the worker.
function workerContext(bridge = mobileBridge('Probe', 'android')) {
  const posted = [], loaded = [], handlers = {};
  const g = createContext({
    ...jsc,
    console,
    performance: {now: () => Date.now()},
    location: {search: '?os=14&dark=0'},
    URLSearchParams,
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    addEventListener: (type, handler) => { handlers[type] = handler; },
    postMessage: message => posted.push(message),
    importScripts: url => {
      loaded.push(url);
      runInContext(url === '/services.js' ? web('services.js') : bridge, g);
    },
  });
  runInContext(web('worker.js'), g);
  return {g, posted, loaded, deliver: data => handlers.message({data})};
}

function relayHarness() {
  const calls = {service: [], log: []};
  const native = {
    systemVersion: () => '14', apiLevel: () => 34, dark: () => false,
    log: text => calls.log.push(text), post() {}, wake() {}, ready() {},
    service: json => calls.service.push(json),
  };
  const sent = [];
  let worker;
  class Worker {
    constructor(url) { this.url = url; worker = this; }
    postMessage(message) { sent.push(message); }
  }
  const g = createContext({__unikitNative: native, Worker, URLSearchParams});
  runInContext(web('relay.js'), g);
  return {g, calls, sent, native, send: service => worker.onmessage({data: {service}}), worker: () => worker};
}

test('worker registers OS service modules before the bridge and init.js installs them next to networking', () => {
  const {g, posted, loaded, deliver} = workerContext();
  assert.deepEqual(loaded, ['/services.js', '/bridge.js']);
  assert.equal(g.__unikitModules, undefined, 'init.js deletes the registry after installing it');
  for (const name of [...names, 'Networking', 'WebSocketModule']) {
    assert.equal(typeof g.nativeModuleProxy[name], 'object', `${name} installed`);
  }
  assert.deepEqual(plain(posted), [{ready: true}], 'worker announces readiness after both scripts load');
  const reading = g.nativeModuleProxy.Clipboard.getString();
  assert.deepEqual(plain(posted.at(-1)), {service: {id: 1, op: 'clipboardGet', args: {}}});
  deliver({serviceResult: '{"id":1,"ok":true,"value":" 붙여넣기 "}'});
  return reading.then(value => assert.equal(value, ' 붙여넣기 '));
});

test('worker close rejects pending service requests before the bundle closes', async () => {
  const {g, posted, deliver} = workerContext('globalThis.__unikitClose = () => { globalThis.closeOrder = "bundle"; };');
  const pending = g.__unikitModules.Clipboard.getString();
  deliver({serviceResult: '{"id":1,"ok":false,"error":"closed"}'});
  await assert.rejects(pending, /closed/);
  const waiting = g.__unikitModules.Clipboard.getString();
  assert.equal(posted.length, 3, 'ready plus two clipboard reads');
  deliver({close: 1});
  await assert.rejects(waiting, /host closed/);
  assert.equal(g.closeOrder, 'bundle', 'the bundle closes after services are rejected');
  g.__unikitModules.ToastAndroid.show('late', 0);
  assert.equal(posted.length, 3, 'a closed worker posts nothing');
});

test('ToastAndroid maps to one bounded toast request per call', () => {
  const {g, requests} = servicesContext();
  const toast = g.__unikitModules.ToastAndroid;
  assert.deepEqual(plain(toast.getConstants()), {SHORT: 0, LONG: 1, TOP: 48, BOTTOM: 80, CENTER: 17});
  toast.show('hi', toast.getConstants().LONG);
  toast.showWithGravity('hi', 0, 48);
  toast.showWithGravityAndOffset('hi', 0, 17, 10, -5);
  assert.deepEqual(plain(requests), [
    {id: 0, op: 'toast', args: {message: 'hi', duration: 1, gravity: 0, x: 0, y: 0}},
    {id: 0, op: 'toast', args: {message: 'hi', duration: 0, gravity: 48, x: 0, y: 0}},
    {id: 0, op: 'toast', args: {message: 'hi', duration: 0, gravity: 17, x: 10, y: -5}},
  ]);
  assert.throws(() => toast.show(42, 0), {name: 'TypeError'});
  assert.throws(() => toast.show('x'.repeat(4097), 0), {name: 'RangeError'});
  assert.throws(() => toast.show('hi', 2), {name: 'RangeError'});
  assert.throws(() => toast.showWithGravity('hi', 0, 99), {name: 'RangeError'});
  assert.throws(() => toast.showWithGravityAndOffset('hi', 0, 48, 2e6, 0), {name: 'RangeError'});
  assert.equal(requests.length, 3, 'invalid calls post nothing');
});

test('Vibration validates patterns and bounds each timing', () => {
  const {g, requests} = servicesContext();
  const vibration = g.__unikitModules.Vibration;
  assert.deepEqual(plain(vibration.getConstants()), {});
  vibration.vibrate(500);
  vibration.vibrate([0, 300, 100, 300]);
  vibration.vibrateByPattern([0, 100, 200], 0);
  vibration.cancel();
  assert.deepEqual(plain(requests), [
    {id: 0, op: 'vibrate', args: {pattern: [500], repeat: -1}},
    {id: 0, op: 'vibrate', args: {pattern: [0, 300, 100, 300], repeat: -1}},
    {id: 0, op: 'vibrate', args: {pattern: [0, 100, 200], repeat: 0}},
    {id: 0, op: 'vibrationCancel', args: {}},
  ]);
  assert.throws(() => vibration.vibrate('500'), {name: 'RangeError'});
  assert.throws(() => vibration.vibrate([]), {name: 'RangeError'});
  assert.throws(() => vibration.vibrate(new Array(65).fill(1)), {name: 'RangeError'});
  assert.throws(() => vibration.vibrate(10001), {name: 'RangeError'});
  assert.throws(() => vibration.vibrate(-1), {name: 'RangeError'});
  assert.throws(() => vibration.vibrateByPattern([100], 1), {name: 'RangeError'});
  assert.throws(() => vibration.vibrate([500.5]), {name: 'RangeError'});
  assert.throws(() => vibration.vibrate([10000, 10000, 10001]), {name: 'RangeError'});
  assert.equal(requests.length, 4);
});

test('ShareModule shares text only and settles from the Android reply', async () => {
  const {g, requests, reply} = servicesContext();
  const share = g.__unikitModules.ShareModule.share;
  assert.deepEqual(plain(g.__unikitModules.ShareModule.getConstants()), {});
  await assert.rejects(share({title: 'x', url: 'https://example.com'}), /URL alone/);
  await assert.rejects(share(null), {name: 'TypeError'});
  await assert.rejects(share({message: 42}), {name: 'TypeError'});
  await assert.rejects(share({message: 'x'.repeat(131073)}), {name: 'RangeError'});
  await assert.rejects(share({message: 'm', title: 'x'.repeat(501)}), {name: 'RangeError'});
  await assert.rejects(share({message: 'm'}, 7), {name: 'TypeError'});
  assert.equal(requests.length, 0);
  const pending = share({message: 'hello', title: 'Subject'}, 'Chooser');
  assert.deepEqual(plain(requests), [{id: 1, op: 'share', args: {message: 'hello', subject: 'Subject', title: 'Chooser'}}]);
  reply({id: 1, ok: true, value: {action: 'sharedAction'}});
  assert.deepEqual(plain(await pending), {action: 'sharedAction'});
  const failed = share({message: 'hello'});
  reply({id: 2, ok: false, error: 'ActivityNotFoundException'});
  await assert.rejects(failed, /ActivityNotFoundException/);
});

test('AccessibilityInfo queries fall back to false and announcements post as fire-and-forget', async () => {
  const {g, requests, reply} = servicesContext();
  const info = g.__unikitModules.AccessibilityInfo;
  const seen = [];
  info.isReduceMotionEnabled(value => seen.push(['reduceMotion', value]));
  info.isTouchExplorationEnabled(value => seen.push(['touchExploration', value]));
  info.isGrayscaleEnabled(value => seen.push(['grayscale', value]));
  info.getRecommendedTimeoutMillis(4000, value => seen.push(['timeout', value]));
  assert.deepEqual(plain(requests.map(r => r.args)), [
    {query: 'reduceMotion'}, {query: 'touchExploration'}, {query: 'grayscale'}, {query: 'timeout', timeout: 4000},
  ]);
  reply({id: 1, ok: true, value: true});
  reply({id: 2, ok: false, error: 'IllegalStateException'});
  reply({id: 3, ok: true, value: false});
  reply({id: 4, ok: false, error: 'IllegalStateException'});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(plain(seen), [['reduceMotion', true], ['touchExploration', false], ['grayscale', false], ['timeout', 4000]]);
  assert.throws(() => info.isReduceMotionEnabled(true), {name: 'TypeError'});
  assert.throws(() => info.getRecommendedTimeoutMillis(-1, () => {}), {name: 'RangeError'});
  info.announceForAccessibility('Done');
  assert.deepEqual(plain(requests.slice(4)), [{id: 0, op: 'announce', args: {message: 'Done'}}]);
  assert.throws(() => info.announceForAccessibility('x'.repeat(4097)), {name: 'RangeError'});
  assert.equal(requests.length, 5);
});

test('Clipboard reads resolve and writes are bounded to 128 Ki UTF-16 units', async () => {
  const {g, requests, reply} = servicesContext();
  const clipboard = g.__unikitModules.Clipboard;
  assert.deepEqual(plain(clipboard.getConstants()), {});
  const reading = clipboard.getString();
  assert.deepEqual(plain(requests), [{id: 1, op: 'clipboardGet', args: {}}]);
  reply({id: 1, ok: true, value: '한국 🚆'});
  assert.equal(await reading, '한국 🚆');
  clipboard.setString('x'.repeat(128 * 1024));
  assert.deepEqual(plain(requests.at(-1)), {id: 0, op: 'clipboardSet', args: {value: 'x'.repeat(128 * 1024)}});
  assert.throws(() => clipboard.setString('x'.repeat(128 * 1024 + 1)), {name: 'RangeError'});
  assert.throws(() => clipboard.setString(null), {name: 'TypeError'});
  assert.equal(requests.length, 2);
});

test('pending requests are bounded, unknown or malformed replies are ignored, close rejects the rest', async () => {
  const {g, requests, reply} = servicesContext();
  const jobs = Array.from({length: 32}, () => g.__unikitModules.Clipboard.getString());
  await assert.rejects(g.__unikitModules.Clipboard.getString(), /unavailable/);
  assert.equal(requests.length, 32);
  reply({id: 99, ok: true, value: 'late'});
  g.__unikitServiceResult('{not json');
  g.__unikitServiceResult('[]');
  g.__unikitServiceResult('null');
  reply({event: 'touchExplorationDidChange', value: true});
  await new Promise(resolve => setImmediate(resolve));
  reply({id: 7, ok: true, value: 'seven'});
  assert.equal(await jobs[6], 'seven');
  g.__unikitServiceClose();
  const results = await Promise.allSettled(jobs);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter(r => r.status === 'rejected').length, 31);
  const message = results.find(r => r.status === 'rejected').reason.message;
  assert.match(message, /host closed/);
  g.__unikitModules.Clipboard.setString('after close');
  g.__unikitModules.ToastAndroid.show('after close', 0);
  assert.equal(requests.length, 32, 'closed worker posts nothing');
});

test('the emitter hook keeps accessibility change events after init.js deletes __unikitAttachEmitter', () => {
  const {g, deliver} = workerContext();
  const emitted = [];
  const reply = message => deliver({serviceResult: JSON.stringify(message)});
  g.RN$registerCallableModule('RCTDeviceEventEmitter', () => ({emit: (...args) => emitted.push(args)}));
  reply({event: 'touchExplorationDidChange', value: true});
  assert.deepEqual(plain(emitted), [['touchExplorationDidChange', true]]);
  reply({event: 'touchExplorationDidChange', value: false});
  reply({event: 'reduceMotionDidChange', value: true});
  reply({event: 'touchExplorationDidChange', value: 1});
  reply({event: 'touchExplorationDidChange'});
  assert.deepEqual(plain(emitted), [['touchExplorationDidChange', true], ['touchExplorationDidChange', false]]);
  assert.equal(g.__unikitAttachEmitter, undefined);
  deliver({close: 1});
  reply({event: 'touchExplorationDidChange', value: true});
  assert.equal(emitted.length, 2);
});

test('relay forwards only allowlisted, re-validated service requests to Java', () => {
  const {calls, send} = relayHarness();
  send({id: 1, op: 'clipboardGet', args: {}});
  send({id: 2, op: 'toast', args: {message: 'hi', duration: 0, gravity: 0, x: 0, y: 0, extra: 'dropped'}});
  assert.deepEqual(calls.service, [
    '{"id":1,"op":"clipboardGet","args":{}}',
    '{"id":2,"op":"toast","args":{"message":"hi","duration":0,"gravity":0,"x":0,"y":0}}',
  ]);
  calls.service.length = 0;
  const refused = [
    null, 'toast', {id: 1, op: 'constructor', args: {}}, {id: 1}, {id: -1, op: 'clipboardGet', args: {}}, {id: 1.5, op: 'clipboardGet', args: {}},
    {id: 1, op: 'clipboardGet'}, {id: 1, op: 'openURL', args: {url: 'https://example.com'}},
    {id: 1, op: 'toast', args: {message: 'x'.repeat(4097), duration: 0, gravity: 0, x: 0, y: 0}},
    {id: 1, op: 'toast', args: {message: 'hi', duration: 2, gravity: 0, x: 0, y: 0}},
    {id: 1, op: 'toast', args: {message: 'hi', duration: 0, gravity: 99, x: 0, y: 0}},
    {id: 1, op: 'toast', args: {message: 'hi', duration: 0, gravity: 0, x: '1', y: 0}},
    {id: 1, op: 'vibrate', args: {pattern: new Array(65).fill(1), repeat: -1}},
    {id: 1, op: 'vibrate', args: {pattern: [10001], repeat: -1}},
    {id: 1, op: 'vibrate', args: {pattern: [100, 100], repeat: 2}},
    {id: 1, op: 'vibrate', args: {pattern: [100.5], repeat: -1}},
    {id: 1, op: 'vibrate', args: {pattern: [10000, 10000, 10001], repeat: -1}},
    {id: 1, op: 'vibrate', args: {pattern: '100', repeat: -1}},
    {id: 1, op: 'share', args: {message: ''}},
    {id: 1, op: 'share', args: {url: 'https://example.com'}},
    {id: 1, op: 'share', args: {message: 'm', subject: 7}},
    {id: 1, op: 'share', args: {message: 'm', title: 'x'.repeat(201)}},
    {id: 1, op: 'accessibilityQuery', args: {query: 'evil'}},
    {id: 1, op: 'accessibilityQuery', args: {query: 'timeout', timeout: -1}},
    {id: 1, op: 'accessibilityQuery', args: {query: 'timeout', timeout: '4000'}},
    {id: 1, op: 'announce', args: {message: 'x'.repeat(4097)}},
    {id: 1, op: 'clipboardSet', args: {value: 'x'.repeat(1024 * 1024 + 1)}},
    {id: 1, op: 'clipboardSet', args: {value: 1}},
  ];
  for (const request of refused) send(request);
  assert.equal(calls.service.length, 0, 'nothing reaches Java');
  assert.equal(calls.log.filter(line => line.startsWith('relay: refused service')).length, refused.length - 4, 'null, non-object, negative and fractional ids are dropped silently');
  send({id: 1, op: 'accessibilityQuery', args: {query: 'timeout', timeout: 2147483647, junk: 1}});
  send({id: 1, op: 'share', args: {message: 'm', title: undefined, subject: 's'}});
  send({id: 1, op: 'vibrate', args: {pattern: [500], repeat: -1}});
  send({id: 1, op: 'vibrationCancel', args: {}});
  assert.deepEqual(calls.service, [
    '{"id":1,"op":"accessibilityQuery","args":{"query":"timeout","timeout":2147483647}}',
    '{"id":1,"op":"share","args":{"message":"m","subject":"s"}}',
    '{"id":1,"op":"vibrate","args":{"pattern":[500],"repeat":-1}}',
    '{"id":1,"op":"vibrationCancel","args":{}}',
  ]);
});

test('relay rate limits side effects and keeps answering queries; Java failures do not break it', () => {
  const {calls, send, native, sent} = relayHarness();
  for (let i = 0; i < 30; i++) send({id: 0, op: 'announce', args: {message: 'x'}});
  assert.equal(calls.service.length, 30);
  send({id: 0, op: 'announce', args: {message: 'x'}});
  send({id: 0, op: 'toast', args: {message: 'x', duration: 0, gravity: 0, x: 0, y: 0}});
  send({id: 4, op: 'share', args: {message: 'hello'}});
  assert.equal(JSON.parse(sent[0].serviceResult).ok, false);
  assert.equal(calls.service.length, 30, 'effects beyond 30 per 10 s are dropped');
  assert.equal(calls.log.filter(line => line === 'relay: service rate limit announce').length, 1);
  assert.equal(calls.log.filter(line => line === 'relay: service rate limit toast').length, 1);
  send({id: 5, op: 'clipboardGet', args: {}});
  assert.equal(calls.service.length, 31, 'queries are not rate limited');
  native.service = () => { throw new Error('bridge gone'); };
  assert.doesNotThrow(() => send({id: 6, op: 'clipboardGet', args: {}}));
  assert.ok(calls.log.includes('relay: service failed clipboardGet'));
});

test('relay returns Java service results to the worker as serviceResult strings', () => {
  const {g, sent, worker} = relayHarness();
  g.__unikitDeliverService('{"id":1,"ok":true,"value":true}');
  g.__unikitDeliverService('{"event":"touchExplorationDidChange","value":true}');
  assert.deepEqual(plain(sent), [
    {serviceResult: '{"id":1,"ok":true,"value":true}'},
    {serviceResult: '{"event":"touchExplorationDidChange","value":true}'},
  ]);
  assert.match(worker().url, /^\/worker\.js\?/);
});

test('Host serves every web file, exposes the service bridge and requests only the VIBRATE permission', () => {
  const host = readFileSync(new URL('java/dev/unikit/host/Host.java', android), 'utf8');
  const served = readdirSync(new URL('web/', android));
  for (const file of served) assert.ok(host.includes(`case "${file}":`), `${file} is served from APK assets`);
  assert.match(host, /public void service\(String json\)/);
  assert.ok(host.includes('services.close()') && host.includes('services.handle(json)'));
  const services = readFileSync(new URL('java/dev/unikit/host/Services.java', android), 'utf8');
  assert.ok(!/startActivity\((?!Intent\.createChooser)[^)]/.test(services.replace(/\s+/g, ' ')), 'only the text chooser is started');
  assert.ok(!/Uri\.parse|setData\(|EXTRA_STREAM|EXTRA_EMAIL|EXTRA_HTML_TEXT/.test(services));
  const manifest = readFileSync(new URL('AndroidManifest.xml', android), 'utf8');
  assert.deepEqual([...manifest.matchAll(/<uses-permission android:name="([^"]+)"/g)].map(m => m[1]), ['android.permission.VIBRATE']);
  assert.match(manifest, /<!-- NETWORK -->/);
});

test('the Android host Java sources compile against android-35', t => {
  const jar = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, `${process.env.HOME}/Android/Sdk`, `${process.env.HOME}/android-sdk`, `${process.env.HOME}/Library/Android/sdk`]
    .map(root => root && join(root, 'platforms/android-35/android.jar')).find(path => path && existsSync(path));
  if (!jar) return t.skip('no Android SDK platform 35 on this machine');
  const out = mkdtempSync(join(tmpdir(), 'unikit-android-services-'));
  t.after(() => rmSync(out, {recursive: true, force: true}));
  const sources = readdirSync(new URL('java/dev/unikit/host/', android)).filter(name => name.endsWith('.java'))
    .map(name => fileURLToPath(new URL(`java/dev/unikit/host/${name}`, android)));
  execFileSync('javac', ['--release', '8', '-encoding', 'UTF-8', '-Xlint:-options', '-classpath', jar, '-d', out, ...sources], {stdio: 'pipe'});
  assert.ok(existsSync(join(out, 'dev/unikit/host/Services.class')));
});
