import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {CLAY_DIR, claySDK} from '../../src/clay-sdk.mjs';
import {clayTree} from '../../src/clay-tree.mjs';
import {rustHost} from '../../src/rust.mjs';

const {library, icu} = claySDK(CLAY_DIR);
const child = spawn(rustHost('unikit-clay'), ['Scroll', '', '--hidden'], {
  env: {...process.env, UNIKIT_CLAY_LIBRARY: library, UNIKIT_CLAY_ICU: icu},
  stdio: ['pipe', 'pipe', 'inherit'], timeout: 20000,
});
const closed = once(child, 'close');
const events = createInterface({input: child.stdout})[Symbol.asyncIterator]();
const send = message => child.stdin.write(JSON.stringify(message) + '\n');
const commit = (revision, tree) => send({type: 'commit', revision, tree: clayTree(tree)});
const view = (tag, backgroundColor) => ({tag, name: 'RCTView', props: {width: 200, height: 100, backgroundColor}});
const rows = [view(4, 0xff167353), view(6, 0xff228855), view(8, 0xff2350ba)];
const scroll = children => [{tag: 2, name: 'RCTScrollView', props: {width: 200, height: 100}, children: [
  {tag: 10, name: 'RCTView', props: {width: 200}, children},
]}];
let last;
async function until(type, matches = () => true) {
  for (;;) {
    const {value, done} = await events.next();
    assert.ok(!done, `No ${type}, last event: ${JSON.stringify(last)}`);
    last = JSON.parse(value);
    if (process.env.UNIKIT_CLAY_TRACE) console.error(value);
    if (last.type === type && matches(last)) return last;
  }
}
const offset = event => event.scrolls.find(([tag]) => tag === 2)[1][1];
try {
  await until('size');
  commit(1, scroll(rows));
  const layout = await until('layout');
  assert.deepEqual(layout.scrolls, [[2, [0, 0], [200, 300]]]);
  send({type: 'wheel', point: [50, 50], delta: [0, 40]});
  await until('scroll', event => offset(event) > 0 && offset(event) < 200);
  send({type: 'scrollTo', tag: 2, offset: null, animated: false});
  await until('scroll', event => offset(event) === 200);
  commit(2, scroll([rows[2], rows[0], rows[1]]));
  const moved = await until('layout', event => event.revision === 2);
  assert.equal(offset(moved), 200);
  assert.equal(moved.boxes.find(([tag]) => tag === 6)[2], 0);
  send({type: 'scrollTo', tag: 2, offset: [0, 0], animated: true});
  await until('scroll', event => offset(event) > 0 && offset(event) < 200);
  await until('scroll', event => offset(event) === 0);
  commit(3, []);
  const empty = await until('layout', event => event.revision === 3);
  assert.deepEqual(empty.boxes, []);
  assert.deepEqual(empty.scrolls, []);
  commit(4, scroll(rows.slice(0, 2)));
  assert.deepEqual((await until('layout', event => event.revision === 4)).scrolls, [[2, [0, 0], [200, 200]]]);
  const inner = {tag: 12, name: 'RCTScrollView', props: {width: 200, height: 100, horizontal: true, nestedScrollEnabled: true}, children: [
    {tag: 14, name: 'RCTScrollContentView', props: {width: 400, height: 100}, children: rows.slice(0, 2)},
  ]};
  commit(5, scroll([inner, rows[2]]));
  const nested = await until('layout', event => event.revision === 5);
  const horizontal = event => event.scrolls.find(([tag]) => tag === 12)[1][0];
  assert.equal(horizontal(nested), 0);
  send({type: 'wheel', point: [140, 40], delta: [40, 0]});
  const sideways = await until('scroll', event => horizontal(event) > 0);
  assert.equal(offset(sideways), 0);
  send({type: 'scrollTo', tag: 2, offset: [0, 60], animated: false});
  const vertical = await until('scroll', event => offset(event) === 60);
  assert.equal(horizontal(vertical), horizontal(sideways));
  child.stdin.end();
  assert.deepEqual(await closed, [0, null]);
  console.log('Clay: wheel, scrollToEnd, retained reorder, animated scroll, empty tree, remount and nested axes passed');
} finally {
  child.kill();
}
