import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createFabric} from '../src/rust-fabric.mjs';
import {createSurface} from '../src/rust.mjs';

const size = {type: 'size', width: 400, height: 300, scale: 1};

test('desktop appearance is available before mounting and changes without a resize', async () => {
  const surface = createSurface('Test', `
    const changes = [];
    RN$AppRegistry = {runApplication() {
      if (nativeModuleProxy.Appearance.getColorScheme() !== 'dark') throw new Error('initial scheme');
      RN$registerCallableModule('RCTDeviceEventEmitter', () => ({emit(name, event) {
        if (name === 'appearanceChanged') changes.push(event.colorScheme);
      }}));
    }};
    RN$stopSurface = () => {
      if (changes.join(',') !== 'light,dark') throw new Error('wrong scheme changes');
    };
  `, assert.fail);
  surface.receive({...size, dark: true});
  for (const dark of [true, false, false, true]) surface.receive({type: 'appearance', dark});
  await surface.close();
});

test('React reports soft errors without stopping the surface, fatal errors still throw', () => {
  const surface = createSurface('Test', `
    RN$AppRegistry = {runApplication() {
      nativeModuleProxy.ExceptionsManager.reportException({isFatal: false, message: 'soft'});
      nativeModuleProxy.ExceptionsManager.reportException({isFatal: true, message: 'fatal'});
    }};
  `, assert.fail);
  assert.throws(() => surface.receive(size), /fatal/);
  surface.close();
});

test('commits exclude React handles, layout is parent relative and removed nodes cannot fire', () => {
  const events = [];
  const {manager, dom, layout, click} = createFabric(tree => {
    assert.doesNotMatch(JSON.stringify(tree), /handle/);
  });
  dom.linkRootNode(1, 'root');
  manager.registerEventHandler((...args) => events.push(args));
  const parent = manager.createNode(2, 'RCTView', 1, null, 'parent');
  const button = manager.createNode(4, 'RCTView', 1, {onLayout: true, onClick: true}, 'button');
  manager.appendChild(parent, button);
  manager.completeRoot(1, [parent]);
  const bounds = [[2, 12, 16, 80, 64], [4, 20, 26, 45, 32]];
  let firstMeasure;
  dom.measure(button, (...args) => { firstMeasure = args; });
  assert.equal(firstMeasure, undefined);
  layout(bounds);
  assert.deepEqual(firstMeasure, [8, 10, 45, 32, 20, 26]);
  layout(bounds);
  click(4);
  assert.equal(dom.getParentNode(button), 'parent');
  assert.deepEqual(events, [
    ['button', 'topLayout', {target: 4, layout: {x: 8, y: 10, width: 45, height: 32}}],
    ['button', 'topClick', {target: 4}],
  ]);
  manager.completeRoot(1, []);
  click(4);
  assert.equal(events.length, 2);
  assert.equal(dom.isConnected(button), false);
});

test('scroll commands await layout; nested offsets move screen coordinates without firing onLayout', () => {
  const events = [], sent = [];
  const {manager, dom, layout, scroll} = createFabric(() => {}, (...args) => sent.push(args));
  dom.linkRootNode(1, 'root');
  manager.registerEventHandler((...args) => events.push(args));
  const outer = manager.createNode(2, 'RCTScrollView', 1, {onScroll: true}, 'outer');
  const inner = manager.createNode(4, 'RCTScrollView', 1, {onScroll: true, onLayout: true}, 'inner');
  const child = manager.createNode(6, 'RCTView', 1, {onLayout: true}, 'button');
  manager.appendChild(inner, child);
  manager.appendChild(outer, inner);
  manager.completeRoot(1, [outer]);
  manager.dispatchCommand(inner, 'scrollTo', [0, 12, false]);
  assert.deepEqual(sent, []);
  layout([[2, 0, 0, 200, 100], [4, 5, 50, 120, 40], [6, 5, 65, 60, 24]], [],
    [[2, [0, 0], [200, 600]], [4, [0, 0], [120, 80]]]);
  assert.deepEqual(sent, [[4, [0, 12], false]]);
  events.length = 0;
  const offsets = [[2, [0, 20], [200, 600]], [4, [0, 12], [120, 80]]];
  scroll(offsets);
  assert.deepEqual(dom.getBoundingClientRect(child), [5, 33, 60, 24]);
  assert.deepEqual(dom.getBoundingClientRect(child, false), [5, 65, 60, 24]);
  dom.measureLayout(child, outer, assert.fail, (...box) => assert.deepEqual(box, [5, 65, 60, 24]));
  dom.measure(child, (...box) => assert.deepEqual(box, [0, 15, 60, 24, 5, 33]));
  assert.deepEqual(dom.getScrollPosition(inner), [0, 12]);
  assert.deepEqual(dom.getScrollSize(outer), [200, 600]);
  assert.deepEqual(dom.getOffset(child), ['inner', 15, 0]);
  layout([[2, 0, 0, 200, 100], [4, 5, 30, 120, 40], [6, 5, 33, 60, 24]], [], offsets);
  assert.deepEqual(events.map(([handle, type]) => [handle, type]), [['outer', 'topScroll'], ['inner', 'topScroll']]);
  manager.completeRoot(1, []);
  manager.dispatchCommand(inner, 'scrollToEnd', [false]);
  layout([]);
  assert.equal(sent.length, 1);
});

test('animated scroll bindings follow independent axes and detach individually', () => {
  const {manager, dom, layout, scroll} = createFabric(() => {});
  dom.linkRootNode(1, 'root');
  manager.completeRoot(1, [manager.createNode(2, 'RCTScrollView', 1, {}, 'scroll')]);
  layout([[2, 0, 0, 50, 50]], [], [[2, [1, 3], [200, 200]]]);
  const x = [], y = [];
  const horizontal = manager.attachScrollValue(2, {setValue: value => x.push(value)}, 0);
  manager.attachScrollValue(2, {setValue: value => y.push(value)});
  scroll([[2, [5, 8], [200, 200]]]);
  horizontal.detach();
  scroll([[2, [10, 12], [200, 200]]]);
  assert.deepEqual(x, [1, 5]);
  assert.deepEqual(y, [3, 8, 12]);
});

test('DOM reads the current revision and rejects tags reused by a different handle', () => {
  const {manager: ui, dom, layout} = createFabric(() => {});
  const root = dom.linkRootNode(1, 'document');
  const a = ui.createNode(2, 'RCTText', 1, {nativeID: 'label', borderWidth: 1, borderLeftWidth: 3}, 'a');
  const b = ui.createNode(4, 'RCTView', 1, {nativeID: 'label'}, 'b');
  const child = ui.createNode(6, 'RCTRawText', 1, {text: '한글🚆'}, 'text');
  ui.appendChild(a, child);
  ui.completeRoot(1, [a, b]);
  layout([[2, 0, 0, 120, 40]]);
  assert.equal(dom.getElementById(1, 'label'), 'a');
  assert.equal(dom.getElementById(2, 'label'), null);
  assert.equal(dom.getTextContent(root), '한글🚆');
  assert.equal(dom.compareDocumentPosition(root, child), 20);
  assert.equal(dom.compareDocumentPosition(child, a), 10);
  assert.equal(dom.compareDocumentPosition(child, b), 4);
  assert.equal(dom.compareDocumentPosition(b, child), 2);
  assert.deepEqual(dom.getBorderWidth(a), [1, 1, 1, 3]);
  ui.completeRoot(1, [b, ui.cloneNodeWithNewProps(a, {nativeID: 'other'})]);
  assert.equal(dom.getElementById(1, 'label'), 'b');
  assert.equal(dom.compareDocumentPosition(a, b), 2);
  ui.completeRoot(1, [b, ui.createNode(2, 'RCTView', 1, {}, 'replacement')]);
  assert.equal(dom.isConnected(a), false);
  assert.equal(dom.getTextContent(a), '');
  assert.equal(dom.compareDocumentPosition(a, b), 1);
});

test('a press on the displayed frame survives unrelated commits but never transfers to another handle', async () => {
  const sent = [];
  const surface = createSurface('Test', `
    const ui = nativeFabricUIManager;
    const dom = nativeModuleProxy.NativeDOMCxx;
    dom.linkRootNode(1, {});
    const button = ui.createNode(2, 'RCTView', 1, {onClick: true}, {});
    ui.registerEventHandler((handle, type) => {
      if (handle !== button.handle || type !== 'topClick') throw new Error('wrong target');
      ui.dispatchCommand(ui.findShadowNodeByTag_DEPRECATED(4), 'focus', []);
    });
    const field = ui.createNode(4, 'RCTSinglelineTextInputView', 1, {}, {});
    RN$AppRegistry = {runApplication() { ui.completeRoot(1, [button, field]); }};
    RN$registerCallableModule('RCTDeviceEventEmitter', () => ({emit(name, state) {
      if (name !== 'appStateDidChange') return;
      const next = state.app_state === 'inactive' ? ui.cloneNodeWithNewProps(button, {width: 40}) : ui.createNode(2, 'RCTView', 1, {onClick: true}, {});
      ui.completeRoot(1, [next, field]);
    }}));
  `, message => sent.push(message));
  surface.receive(size);
  const layout = revision => surface.receive({type: 'layout', revision, boxes: [[2, 0, 0, 20, 30]]});
  layout(1);
  surface.receive({type: 'focus', active: false});
  surface.receive({type: 'click', revision: 1, tag: 2});
  layout(2);
  assert.equal(sent.at(-1).command, 'focus');
  surface.receive({type: 'focus', active: true});
  surface.receive({type: 'click', revision: 2, tag: 2});
  layout(3);
  assert.equal(sent.filter(m => m.command === 'focus').length, 1);
  await surface.close();
});

test('pending commits do not starve measurements, layout, scroll, image events or commands', async () => {
  const sent = [];
  const surface = createSurface('Test', `
    const ui = nativeFabricUIManager, dom = nativeModuleProxy.NativeDOMCxx;
    const events = [];
    RN$AppRegistry = {runApplication() {
      dom.linkRootNode(1, {});
      const list = ui.createNode(2, 'RCTScrollView', 1, {onScroll: true, onLayout: true, onClick: true}, {});
      const field = ui.createNode(4, 'RCTSinglelineTextInputView', 1, {}, {});
      const image = ui.createNode(6, 'RCTImageView', 1, {source: [{uri: 'file:///assets/a.png'}]}, {});
      const next = ui.createNode(8, 'RCTSinglelineTextInputView', 1, {}, {});
      ui.registerEventHandler((handle, name, payload) => events.push(name));
      ui.completeRoot(1, [list, field, image]);
      ui.dispatchCommand(list, 'scrollTo', [0, 30, false]);
      ui.dispatchCommand(field, 'focus', []);
      dom.measure(list, (x, y, w) => events.push('width=' + w));
      ui.completeRoot(1, [list, field, image, next]);
      ui.dispatchCommand(next, 'focus', []);
      dom.measure(next, (x, y, w) => events.push('next=' + w));
    }};
    RN$stopSurface = () => {
      const expected = 'topClick,width=100,topScroll,topLayout,topLoadStart,topLoad,topLoadEnd,topScroll,next=20';
      if (events.join(',') !== expected) throw new Error(events.join(','));
    };
  `, message => sent.push(message));
  surface.receive(size);
  surface.receive({type: 'click', revision: 2, tag: 2});
  surface.receive({type: 'click', revision: 1, tag: 2});
  surface.receive({type: 'imageReady', revision: 1, image: [6, 8, 9]});
  const boxes = [[2, 0, 0, 100, 50]];
  surface.receive({type: 'layout', revision: 1, boxes, scrolls: [[2, [0, 10], [100, 200]]]});
  assert.deepEqual(sent.map(m => [m.type, m.tag]), [['commit', undefined], ['scrollTo', 2], ['inputCommand', 4], ['commit', undefined]]);
  surface.receive({type: 'scroll', revision: 1, scrolls: [[2, [0, 30], [100, 200]]]});
  surface.receive({type: 'layout', revision: 2, boxes: [...boxes, [8, 0, 0, 20, 20]], images: [[6, 8, 9]], scrolls: [[2, [0, 30], [100, 200]]]});
  assert.equal(sent.at(-1).tag, 8);
  await surface.close();
});

test('replaced sources and reused tags cannot inherit a previous frame’s load or click', () => {
  const events = [];
  const {manager: ui, dom, capture, layout, click, imageReady} = createFabric(() => {});
  dom.linkRootNode(1, {});
  ui.registerEventHandler((handle, name, payload) => events.push([handle, name, payload.source?.uri]));
  const image = ui.createNode(2, 'RCTImageView', 1, {source: [{uri: 'old'}]}, 'image');
  ui.completeRoot(1, [image, ui.createNode(4, 'RCTView', 1, {onClick: true}, 'old')]);
  const previous = capture();
  ui.completeRoot(1, [ui.cloneNodeWithNewProps(image, {source: [{uri: 'new'}]}), ui.createNode(4, 'RCTView', 1, {onClick: true}, 'new')]);
  layout([], [[2, 1, 1]], [], previous, true);
  click(4);
  imageReady([2, 1, 1]);
  assert.deepEqual(events, []);
  layout([]);
  imageReady([2, 2, 2]);
  imageReady([2, 2, 2]);
  assert.deepEqual(events, [['image', 'topLoadStart', undefined], ['image', 'topLoad', 'new'], ['image', 'topLoadEnd', undefined]]);
});

test('only one frame is in flight; the latest snapshot replaces intermediate commits', () => {
  const sent = [];
  const surface = createSurface('Test', `
    RN$AppRegistry = {runApplication() {
      nativeModuleProxy.NativeDOMCxx.linkRootNode(1, {});
      const ui = nativeFabricUIManager;
      ui.registerEventHandler(() => { throw new Error('stale click'); });
      for (const width of [20, 40, 60]) {
        const node = ui.createNode(2, 'RCTView', 1, {width, onClick: true}, {});
        ui.completeRoot(1, [node]);
      }
    }};
  `, message => sent.push(message));
  surface.receive(size);
  assert.equal(sent.length, 1);
  surface.receive({type: 'layout', revision: 1, boxes: []});
  assert.deepEqual(sent.map(m => m.tree[0].props.width), [20, 60]);
  surface.receive({type: 'click', revision: 1, tag: 2});
  assert.throws(() => surface.receive({type: 'layout', revision: 1, boxes: []}), /Unexpected Rust layout/);
  surface.close();
});
