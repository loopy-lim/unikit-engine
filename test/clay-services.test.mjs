import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createFabric} from '../src/rust-fabric.mjs';
import {accessibilitySetting, createAccess} from '../src/rust-access.mjs';
import {desktopLinking} from '../src/rust-linking.mjs';
import {createObservers} from '../src/rust-observers.mjs';

function setup(access) {
  const fabric = createFabric(() => {}, null, null, access);
  const events = [];
  const ui = fabric.manager;
  ui.registerEventHandler((handle, name, payload) => events.push([handle, name, payload]));
  fabric.dom.linkRootNode(1, {});
  const view = (tag, props = {}, name = 'RCTView') => ui.createNode(tag, name, 1, props, {});
  return {fabric, ui, view, events};
}

test('desktop links reject unsafe schemes before discovery and never interpolate link data into commands', async () => {
  for (const system of ['linux', 'darwin', 'win32']) {
    const calls = [];
    const links = desktopLinking(system, async (file, args, options) => {
      calls.push({file, args, options});
      return {stdout: system === 'linux' ? 'test.desktop\n' : 'True\r\n'};
    }, () => true);
    for (const bad of ['file:///home', 'http://localhost', 'data:,Hi', 'https://u:p@example.org', 'https://ex.org/%0a',
      'javascript:alert(1)', 'https://example.org/\n', '--help', 'https://', 'https://example.org/' + 'q'.repeat(4096)]) {
      assert.equal(await links.canOpenURL(bad), false);
      await assert.rejects(links.openURL(bad));
    }
    assert.equal(calls.length, 0);
    const url = 'https://example.org/a?x=1&y=$(whoami)';
    assert.ok(await links.canOpenURL(url));
    await links.openURL(url);
    const {args, options} = calls.at(-1);
    if (system === 'win32') {
      assert.equal(options.env.UNIKIT_LINK_TARGET, url);
      assert.ok(!args.join(' ').includes('example.org'));
    } else assert.deepEqual(args, [url]);
    await links.openSettings();
  }
  const links = desktopLinking('linux', async () => { throw new Error('private arguments'); }, () => true);
  assert.equal(await links.canOpenURL('https://example.org'), false);
  await assert.rejects(links.openURL('https://example.org'), {message: 'Unable to open HTTPS link'});
});

test('motion preference negates enable-animations and rejects malformed output', async () => {
  const read = value => accessibilitySetting('ReduceMotion', 'linux', async () => ({stdout: value}));
  assert.equal(await read('true\n'), false);
  assert.equal(await read('false'), true);
  await assert.rejects(read('unknown'));
  const {manager} = createAccess(() => {}, () => read('unknown'));
  assert.equal(await new Promise(manager.getCurrentReduceMotionState), false);
  assert.equal(await new Promise(manager.getCurrentBoldTextState), false);
});

test('accessibility targets track mounted handles, respect modal scope and keep secure values private', () => {
  const sent = [];
  const access = createAccess(m => sent.push(m));
  const {ui, view, fabric, events} = setup(access);
  const action = view(2, {accessibilityLabel: 'Save', onClick: true});
  const password = view(3, {secureTextEntry: true, text: 'private', accessibilityValue: {text: 'private'}}, 'RCTSinglelineTextInputView');
  const hidden = view(4, {accessibilityElementsHidden: true});
  const modal = view(5, {accessibilityViewIsModal: true, accessibilityLabel: 'Dialog'});
  ui.appendChild(hidden, modal);
  const boxes = [2, 3, 4, 5].map(tag => [tag, 0, 0, 100, 20]);
  ui.completeRoot(1, [action, password, hidden]);
  access.event({active: true});
  access.manager.announceForAccessibility('Too early');
  assert.deepEqual(sent, []);
  fabric.layout(boxes);
  assert.deepEqual(sent[0].items.map(i => i.role), ['button', 'password']);
  assert.ok(!JSON.stringify(sent).includes('private'));
  const id = sent[0].items[0].id;
  access.event({id, action: 'click'});
  assert.equal(events.length, 1);
  ui.completeRoot(1, [action, modal]);
  fabric.layout(boxes);
  assert.deepEqual(sent.at(-1).items.map(i => i.name), ['Dialog']);
  access.event({id, action: 'click'});
  ui.completeRoot(1, [view(2, {onClick: true})]);
  fabric.layout(boxes);
  access.event({id, action: 'click'});
  assert.equal(events.length, 1);
  assert.notEqual(sent.at(-1).items[0].id, id);
  access.event({active: false});
  access.manager.announceForAccessibility('Inactive');
  assert.ok(sent.every(m => m.type === 'accessTree'));
  access.close();
});

test('primary pointer capture redirects drag coordinates, releases on cancellation and never transfers to reused tags', () => {
  const {ui, view, fabric, events} = setup();
  const a = view(2), b = view(3);
  const boxes = [[2, 5, 0, 10, 10], [3, 25, 0, 10, 10]];
  ui.completeRoot(1, [a, b]);
  fabric.layout(boxes);
  const pointer = name => fabric.pointer({tag: 2, name, x: 10, y: 5}, 'mouse');
  const dom = fabric.dom;
  dom.setPointerCapture(b, 1);
  assert.ok(!dom.hasPointerCapture(b, 1));
  pointer('touchstart');
  dom.setPointerCapture(b, 1);
  assert.ok(dom.hasPointerCapture(b, 1));
  pointer('touchmove');
  assert.equal(events.at(-1)[0], b.handle);
  assert.equal(events.at(-1)[2].offsetX, -15);
  pointer('touchcancel');
  assert.ok(!dom.hasPointerCapture(b, 1));
  assert.deepEqual(events.map(e => e[1]), ['topPointerDown', 'topGotPointerCapture', 'topPointerMove', 'topPointerCancel', 'topLostPointerCapture']);
  pointer('touchstart');
  dom.setPointerCapture(b, 1);
  const replacement = view(3);
  ui.completeRoot(1, [view(2), replacement]);
  fabric.layout(boxes);
  assert.ok(!dom.hasPointerCapture(replacement, 1));
  pointer('touchend');
  assert.equal(events.length, 7);
});

test('native observers apply insets, skip unchanged sizes, intersect on scroll and stop queued callbacks on close', () => {
  const {ui, view, fabric} = setup();
  const queue = [];
  const observers = fabric.observe(createObservers, task => queue.push(task), () => 123);
  observers.size(200, 120, 2);
  const {NativeResizeObserverCxx: resize, NativeIntersectionObserverCxx: intersect, NativeMutationObserverCxx: mutation} = observers.modules;
  const scroll = view(2, {}, 'RCTScrollView');
  const target = view(3, {padding: 2, borderWidth: 1});
  ui.appendChild(scroll, target);
  ui.completeRoot(1, [scroll]);
  let callbacks = 0;
  for (const channel of [resize, intersect, mutation]) channel.connect(() => callbacks++, handle => handle);
  const token = resize.observe({resizeObserverId: 1, targetShadowNode: target});
  intersect.observeV2({intersectionObserverId: 2, targetShadowNode: target, thresholds: [0.5], rootShadowNode: scroll});
  mutation.observe({mutationObserverId: 3, targetShadowNode: scroll, subtree: true});
  const boxes = [[2, 0, 0, 100, 80], [3, 0, 75, 30, 20]];
  fabric.layout(boxes);
  fabric.layout(boxes);
  queue.splice(0).forEach(fn => fn());
  assert.equal(callbacks, 2);
  const records = resize.takeRecords();
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].contentRect, [2, 2, 24, 14]);
  assert.deepEqual(records[0].devicePixelContentBoxSize, [48, 28]);
  assert.equal(intersect.takeRecords()[0].isIntersectingAboveThresholds, false);
  fabric.scroll([[2, [0, 10], [100, 180]]]);
  assert.equal(intersect.takeRecords()[0].isIntersectingAboveThresholds, true);
  intersect.observeV2({intersectionObserverId: 4, targetShadowNode: target, thresholds: [0], rootMargin: '50%'});
  fabric.layout(boxes);
  assert.deepEqual(intersect.takeRecords().find(r => r.intersectionObserverId === 4).rootRect, [-100, -60, 400, 240]);
  resize.unobserve(1, token);
  ui.completeRoot(1, [ui.cloneNodeWithNewChildren(scroll)]);
  assert.deepEqual(mutation.takeRecords()[0].removedNodes, [target.handle]);
  observers.close();
  queue.splice(0).forEach(fn => fn());
  assert.equal(callbacks, 2);
});
