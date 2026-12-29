import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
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
try {
  await until('size');
  const tree = clayTree([
    {tag: 2, name: 'RCTSinglelineTextInputView', props: {width: 200, height: 50, secureTextEntry: true}},
    {tag: 4, name: 'RCTMultilineTextInputView', props: {width: 200, height: 80}},
    {tag: 6, name: 'RCTSinglelineTextInputView', props: {width: 200, height: 50, submitBehavior: 'submit'}},
  ]);
  send({type: 'commit', revision: 1, tree});
  await until('layout');
  focus(2);
  assert.equal((await until('input', 'topFocus')).tag, 2);
  send({type: 'key', text: 'test'});
  assert.equal((await until('input', 'topChange')).payload.eventCount, 1);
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
  send({type: 'key', text: 'before'});
  await until('input', 'topChange');
  send({type: 'inputCommand', tag: 6, command: 'setTextAndSelection', args: [0, 'stale', 0, 0]});
  key('Enter');
  assert.equal((await until('input', 'topSubmitEditing')).payload.text, 'before');
  send({type: 'key', text: 'after'});
  assert.equal((await until('input', 'topChange')).payload.text, 'beforeafter');
  child.stdin.end();
  assert.deepEqual(await exit, [0, null]);
  console.log('Clay: secure selection, stale paste, multiline newline and submit without blur passed');
} finally {
  child.kill();
}
