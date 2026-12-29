import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createContext, runInContext} from 'node:vm';
import {mobileBytes} from '../src/mobile-bytes.mjs';
import {mobileBridge} from '../src/mobile.mjs';

const jsc = {
  __unikitEncode: text => Buffer.from(text).toString('base64'),
  __unikitDecode: encoded => Buffer.from(encoded, 'base64').toString('utf8'),
  __unikitByteLength: text => Buffer.byteLength(text),
  __unikitUUID: () => crypto.randomUUID(),
};

for (const [name, globals] of [['JSC', jsc], ['Worker', globalThis]]) {
  test(`${name} network bytes round-trip UTF-8, offsets and base64 padding`, () => {
    const {Buffer: Bytes, TextDecoder: Decoder} = mobileBytes(globals);
    const text = '한국 🚆';
    assert.equal(Bytes.byteLength(text), Buffer.byteLength(text));
    assert.equal(new Decoder('UTF-8').decode(Bytes.from(text)), text);
    for (const size of [0, 1, 2, 3, 253, 65535, 65536]) {
      const input = Buffer.alloc(size);
      for (let i = 0; i < size; i++) input[i] = i;
      const bytes = Bytes.from(input.toString('base64'), 'base64');
      assert.deepEqual(Buffer.from(bytes), input);
      assert.equal(bytes.subarray(1).toString('base64'), input.subarray(1).toString('base64'));
    }
    for (const bad of ['A===', '++=!', 'abcd?', 'ab==', 'AA=a']) assert.throws(() => Bytes.from(bad, 'base64'));
  });
}

test('mobile platform modules survive transport installation and link before app startup', async () => {
  for (const platform of ['ios', 'android']) {
    const Clipboard = {async getString() { return '한글'; }};
    const g = createContext({...jsc, __unikitModules: {Clipboard}, __unikitPost() {}, __unikitWake() {}, __unikitNow: () => 12});
    runInContext(mobileBridge('Probe', platform, 'clay'), g);
    assert.equal(g.nativeModuleProxy.Clipboard, Clipboard);
    assert.equal(typeof g.nativeModuleProxy.Networking.sendRequest, 'function');
    assert.equal(typeof g.nativeModuleProxy.WebSocketModule.connect, 'function');
    assert.equal(g.__unikitModules, undefined);
    g.__unikitLink(['RNCClipboard'], true);
    assert.equal(await g.nativeModuleProxy.RNCClipboard.hasString(), true);
    g.__unikitClose();
  }
});

test('mobile Clay maps Fabric nodes without Node globals and drains asynchronous frame batches', () => {
  const messages = [];
  const g = createContext({...jsc, __unikitPost: json => messages.push(JSON.parse(json)), __unikitWake() {}, __unikitNow: () => 12});
  runInContext(mobileBridge('Probe', 'android', 'clay'), g);
  const ui = g.nativeFabricUIManager;
  g.nativeModuleProxy.NativeDOMCxx.linkRootNode(1, {});
  const view = ui.createNode(2, 'RCTView', 1, {width: 120}, 'view');
  const text = ui.createNode(4, 'RCTText', 1, {}, 'text');
  ui.appendChild(text, ui.createNode(6, 'RCTRawText', 1, {text: '한글🚆'}, 'raw'));
  ui.appendChild(view, text);
  ui.completeRoot(1, [view]);
  ui.completeRoot(1, [text]);
  assert.equal(messages.length, 1);
  const [node] = messages[0].tree;
  assert.equal(node.kind, 'view');
  assert.match(node.style, /width:120px/);
  assert.equal(node.children[0].children[0].attrs.text, '한글🚆');
  g.__unikitReceive(JSON.stringify({type: 'clay', paint: true, events: [
    {type: 'layout', revision: 1, boxes: [[2, 0, 0, 120, 60], [4, 0, 0, 54, 18]], scrolls: []},
  ]}));
  assert.equal(messages[1].revision, 2);
  assert.equal(messages[1].tree[0].kind, 'text');
  g.__unikitClose();
});

test('Clay taps before layout use the in-flight handle, not a later reuse of the tag', () => {
  const taps = [];
  const g = createContext({...jsc, __unikitPost() {}, __unikitWake() {}, __unikitNow: () => 12});
  runInContext(mobileBridge('Probe', 'android', 'clay'), g);
  const ui = g.nativeFabricUIManager;
  g.nativeModuleProxy.NativeDOMCxx.linkRootNode(1, {});
  ui.registerEventHandler((handle, name) => taps.push([handle, name]));
  const mount = handle => ui.completeRoot(1, [ui.createNode(2, 'RCTView', 1, {onClick: true}, handle)]);
  const tap = revision => g.__unikitReceive(JSON.stringify({type: 'clay', events: [{type: 'click', tag: 2, revision}]}));
  mount('original');
  tap(1);
  mount('replacement');
  tap(1);
  tap(2);
  g.__unikitReceive(JSON.stringify({type: 'layout', revision: 1, boxes: []}));
  tap(1);
  tap(2);
  assert.deepEqual(taps, [['original', 'topClick'], ['replacement', 'topClick']]);
  g.__unikitClose();
});

test('mobile scroll schedules one advance per frame and ignores stale responses after a commit', () => {
  const messages = [];
  const g = createContext({...jsc, __unikitPost: json => messages.push(JSON.parse(json)), __unikitWake() {}, __unikitNow: () => 12});
  runInContext(mobileBridge('Probe', 'ios'), g);
  const ui = g.nativeFabricUIManager;
  g.nativeModuleProxy.NativeDOMCxx.linkRootNode(1, {});
  const view = ui.createNode(2, 'RCTScrollView', 1, {}, 'list');
  const layout = (revision, animating) => g.__unikitReceive(JSON.stringify({type: 'layout', revision, animating, boxes: [[2, 0, 0, 40, 20]]}));
  const animate = revision => g.__unikitReceive(JSON.stringify({type: 'animation', revision, animating: true}));
  ui.completeRoot(1, [view]);
  layout(1, false);
  ui.dispatchCommand(view, 'scrollToEnd', [true]);
  assert.equal(messages.at(-1).animated, true);
  animate(1);
  animate(1);
  g.__unikitTick();
  g.__unikitTick();
  assert.deepEqual(messages.filter(m => m.type === 'advance'), [{type: 'advance', revision: 1}]);
  ui.completeRoot(1, [view]);
  animate(1);
  g.__unikitTick();
  assert.equal(messages.at(-1).type, 'commit');
  layout(2, true);
  g.__unikitTick();
  assert.deepEqual(messages.at(-1), {type: 'advance', revision: 2});
  animate(2);
  g.__unikitClose();
  g.__unikitTick();
  assert.equal(messages.filter(m => m.type === 'advance').length, 2);
});

test('mobile networking delivers events, cancels requests and stops polling on teardown', async () => {
  const messages = [], events = [];
  const g = createContext({...jsc, __unikitPost: json => messages.push(JSON.parse(json)), __unikitWake() {}, __unikitNow: () => 12});
  runInContext(mobileBridge('Probe', 'ios'), g);
  g.RN$registerCallableModule('RCTDeviceEventEmitter', () => ({emit: (...args) => events.push(args)}));
  const {Networking, BlobModule, FileReaderModule, WebSocketModule} = g.nativeModuleProxy;
  BlobModule.createFromParts([{type: 'string', data: '한글🚆'}], 'one');
  const blob = {__collector: g.__blobCollectorProvider('one'), offset: 0, size: 10};
  assert.equal(await FileReaderModule.readAsText(blob, 'UTF-8'), '한글🚆');
  const query = {url: 'https://example.com/', method: 'POST', data: {blob}, responseType: 'text', timeout: 5000};
  let id;
  Networking.sendRequest(query, value => { id = value; });
  assert.equal(messages[0].type, 'network');
  assert.equal(messages[0].body, Buffer.from('한글🚆').toString('base64'));
  const reply = (...updates) => g.__unikitReceive(JSON.stringify({type: 'network', events: updates}));
  reply({id, kind: 'headers', headers: {}, status: 200, text: query.url}, {id, kind: 'data', text: 'ok'}, {id, kind: 'done'});
  assert.deepEqual(events.map(e => e[0]), ['didReceiveNetworkResponse', 'didReceiveNetworkData', 'didCompleteNetworkResponse']);
  Networking.sendRequest(query, value => { id = value; });
  Networking.abortRequest(id);
  reply({id, kind: 'error'});
  assert.equal(events.length, 3);
  assert.equal(messages.at(-1).op, 'abort');
  WebSocketModule.connect('wss://example.com/', [], {}, 55);
  reply({id: messages.at(-1).id, kind: 'open', text: ''});
  WebSocketModule.send('hello', 55);
  assert.equal(messages.at(-1).body, 'hello');
  const sent = messages.length;
  g.__unikitClose();
  g.__unikitTick();
  assert.equal(messages.length, sent);
});
