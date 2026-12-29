import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {claySDK, CLAY_DIR} from '../../src/clay-sdk.mjs';
import {clayTree} from '../../src/clay-tree.mjs';
import {rustHost} from '../../src/rust.mjs';

const {library, icu} = claySDK(process.argv[2] ?? CLAY_DIR);
const child = spawn(rustHost('unikit-clay'), ['Editor', '', '--hidden'], {
  env: {...process.env, UNIKIT_CLAY_LIBRARY: library, UNIKIT_CLAY_ICU: icu},
  stdio: ['pipe', 'pipe', 'inherit'], timeout: 15000,
});
const exit = once(child, 'close');
const messages = createInterface({input: child.stdout})[Symbol.asyncIterator]();
const send = message => child.stdin.write(JSON.stringify(message) + '\n');
const focus = tag => send({type: 'inputCommand', command: 'focus', tag, args: []});
const key = (key, control = false) => send({type: 'key', key, control});
async function until(type, name) {
  for (;;) {
    const {value, done} = await messages.next();
    assert.ok(!done, `No ${name ?? type} before host exit`);
    const event = JSON.parse(value);
    if (event.type === 'clipboard') assert.equal(event.op, 'paste', 'password text reached clipboard');
    if (event.type === type && (!name || event.name === name)) return event;
    assert.ok(!['topChange', 'topSubmitEditing'].includes(event.name), `Unexpected ${event.name} from ${event.tag}`);
  }
}
async function previewPixels([, left, top], visible) {
  for (let attempt = 0; attempt < 40; attempt++) {
    await delay(20);
    let ink = 0;
    for (let y = 5; y < 48; y += 4) {
      for (let x = 8; x < 72; x += 4) {
        send({type: 'sample', x: left + x, y: top + y});
        const {pixel} = await until('sample');
        if (pixel != null && pixel < 0xaaaaaa) ink++;
      }
    }
    if (visible ? ink > 6 : ink === 0) return;
  }
  assert.fail(`Expected preedit pixels: ${visible}`);
}
try {
  await until('size');
  const tree = clayTree([
    {tag: 2, name: 'RCTSinglelineTextInputView', props: {width: 200, height: 50, secureTextEntry: true}},
    {tag: 4, name: 'RCTMultilineTextInputView', props: {width: 200, height: 80}},
    {tag: 6, name: 'RCTSinglelineTextInputView', props: {width: 200, height: 50, text: '', fontSize: 24, color: '#000000', backgroundColor: '#ffffff', submitBehavior: 'submit'}},
  ]);
  send({type: 'commit', revision: 1, tree});
  await until('layout');
  focus(2);
  assert.equal((await until('input', 'topFocus')).tag, 2);
  send({type: 'ime', preedit: 'ignored'});
  send({type: 'key', text: 'test'});
  assert.deepEqual((await until('input', 'topChange')).payload, {text: 'test', eventCount: 1});
  key('a', true);
  while ((await until('input', 'topSelectionChange')).payload.selection.start !== 0) {}
  key('c', true);
  key('x', true);
  key('v', true);
  const {serial} = await until('clipboard');
  focus(4);
  assert.equal((await until('input', 'topFocus')).tag, 4);
  send({type: 'clipboardResult', serial, ok: true, text: 'stale'});
  key('Enter');
  assert.equal((await until('input', 'topChange')).payload.text, '\n');
  focus(6);
  assert.equal((await until('input', 'topFocus')).tag, 6);
  send({type: 'ime', preedit: 'MMMMM'});
  send({type: 'commit', revision: 2, tree});
  const field = (await until('layout')).boxes.find(([tag]) => tag === 6);
  await previewPixels(field, true);
  send({type: 'ime', preedit: ''});
  await previewPixels(field, false);
  send({type: 'ime', preedit: 'ㅎ'});
  send({type: 'ime', preedit: '한'});
  send({type: 'commit', revision: 3, tree});
  await until('layout');
  send({type: 'ime', commit: '한'});
  assert.deepEqual((await until('input', 'topChange')).payload, {text: '한', eventCount: 1});
  send({type: 'ime', preedit: '글🚆'});
  send({type: 'ime', preedit: ''});
  key('Enter');
  assert.deepEqual((await until('input', 'topSubmitEditing')).payload, {text: '한', eventCount: 1});
  key('a', true);
  while ((await until('input', 'topSelectionChange')).payload.selection.start !== 0) {}
  send({type: 'ime', preedit: 'ㄱ'});
  key('Escape');
  send({type: 'key', text: 'before'});
  assert.deepEqual((await until('input', 'topChange')).payload, {text: 'before', eventCount: 2});
  send({type: 'inputCommand', tag: 6, command: 'setTextAndSelection', args: [0, 'stale', 0, 0]});
  key('Enter');
  assert.equal((await until('input', 'topSubmitEditing')).payload.text, 'before');
  send({type: 'key', text: 'after'});
  assert.equal((await until('input', 'topChange')).payload.text, 'beforeafter');
  send({type: 'ime', preedit: '🚆'});
  send({type: 'ime', commit: '🚆'});
  assert.deepEqual((await until('input', 'topChange')).payload, {text: 'beforeafter🚆', eventCount: 4});
  assert.deepEqual((await until('input', 'topSelectionChange')).payload.selection, {start: 13, end: 13});
  key('Backspace');
  assert.equal((await until('input', 'topChange')).payload.text, 'beforeafter');
  send({type: 'ime', commit: '👩‍💻e\u0301'});
  assert.equal((await until('input', 'topChange')).payload.text, 'beforeafter👩‍💻e\u0301');
  key('Backspace');
  assert.equal((await until('input', 'topChange')).payload.text, 'beforeafter👩‍💻');
  send({type: 'inputCommand', tag: 6, command: 'setTextAndSelection', args: [7, null, 11, 11]});
  while ((await until('input', 'topSelectionChange')).payload.selection.start !== 11) {}
  key('Delete');
  assert.equal((await until('input', 'topChange')).payload.text, 'beforeafter');
  send({type: 'ime', commit: '1\r\n2'});
  assert.equal((await until('input', 'topChange')).payload.text, 'beforeafter1 2');
  send({type: 'ime', commit: '🚆한🚆Z'});
  assert.equal((await until('input', 'topChange')).payload.text, 'beforeafter1 2🚆한🚆Z');
  send({type: 'inputCommand', tag: 6, command: 'setTextAndSelection', args: [10, null, 16, 17]});
  while ((await until('input', 'topSelectionChange')).payload.selection.start !== 16) {}
  send({type: 'deleteSurrounding', tag: 4, before: 3, after: 0});
  send({type: 'deleteSurrounding', tag: 6, before: 2, after: 1});
  assert.equal((await until('input', 'topChange')).payload.text, 'beforeafter1 2한Z');
  while ((await until('input', 'topSelectionChange')).payload.selection.end !== 15) {}
  send({type: 'ime', preedit: 'pending'});
  const numeric = clayTree([{tag: 8, name: 'RCTSinglelineTextInputView', props: {
    width: 200, height: 50, keyboardType: 'number-pad', maxLength: 3, submitBehavior: 'submit',
  }}]);
  send({type: 'commit', revision: 4, tree: numeric});
  await until('layout');
  focus(8);
  assert.equal((await until('input', 'topFocus')).tag, 8);
  send({type: 'ime', preedit: '1234'});
  send({type: 'key', text: '1'});
  assert.deepEqual((await until('input', 'topChange')).payload, {text: '1', eventCount: 1});
  send({type: 'ime', commit: '234'});
  assert.deepEqual((await until('input', 'topChange')).payload, {text: '123', eventCount: 2});
  send({type: 'inputCommand', tag: 8, command: 'setTextAndSelection', args: [2, null, 1, 2]});
  while ((await until('input', 'topSelectionChange')).payload.selection.start !== 1) {}
  send({type: 'ime', commit: '45'});
  assert.deepEqual((await until('input', 'topChange')).payload, {text: '143', eventCount: 3});
  key('Enter');
  assert.equal((await until('input', 'topSubmitEditing')).payload.text, '143');
  child.stdin.end();
  assert.deepEqual(await exit, [0, null]);
  console.log('Clay: secure selection, paste, multiline, IME preview/cancel/commit, grapheme deletion, remount and maxLength passed');
} finally {
  child.kill();
}
