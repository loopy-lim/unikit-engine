import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {claySDK, CLAY_DIR} from '../../src/clay-sdk.mjs';
import {clayTree} from '../../src/clay-tree.mjs';
import {createSurface, rustHost} from '../../src/rust.mjs';

export async function checkAnimations(dir) {
  const {library, icu} = claySDK(CLAY_DIR);
  const host = spawn(rustHost('unikit-clay'), ['Animated', '', '--hidden'], {
    env: {...process.env, UNIKIT_CLAY_LIBRARY: library, UNIKIT_CLAY_ICU: icu},
    stdio: ['pipe', 'pipe', 'inherit'], timeout: 15000,
  });
  const closed = once(host, 'close');
  const write = message => host.stdin.write(JSON.stringify(message) + '\n');
  let started = false, finished = false, blocked = false, middle = false, revision = 0;
  const surface = createSurface('Counter', readFileSync(join(dir, 'app.bundle.js'), 'utf8'), message => {
    if (message.type === 'animated' && message.ops.some(op => op[0] === 'startAnimatingNode')) started = true;
    if (message.type === 'commit') {
      assert.ok(!blocked, 'React commit while sampling native animation');
      revision = message.revision;
    }
    write(message);
  }, assert.fail, {mapTree: clayTree});
  try {
    const events = createInterface({input: host.stdout})[Symbol.asyncIterator]();
    const next = async () => {
      const {value, done} = await events.next();
      assert.ok(!done, 'Animation host closed early');
      return JSON.parse(value);
    };
    const sample = async (x, y, receive) => {
      write({type: 'sample', x, y});
      for (;;) {
        const event = await next();
        if (event.type === 'sample') return event.pixel;
        receive(event);
      }
    };
    const pending = [];
    while (!started) {
      const event = await next();
      surface.receive(event);
      if (event.type === 'layout') await delay(35);
    }
    blocked = true;
    while (!finished) {
      const pixel = await sample(50, 20, event => {
        pending.push(event);
        if (event.type === 'animated' && event.events.some(e => e.finished && e.value === 1)) finished = true;
      });
      if (pixel > 0 && pixel < 0xffffff) middle = true;
      await delay(15);
    }
    assert.ok(middle, 'Expected a native frame between transparent and opaque');
    blocked = false;
    for (const event of pending) surface.receive(event);
    let complete = false;
    for (let i = 0; i < 60 && !complete; i++) {
      await delay(15);
      complete = await sample(110, 20, event => surface.receive(event)) === 0;
    }
    assert.ok(complete, 'Expected final translated black rectangle');
    assert.equal(await sample(10, 20, event => surface.receive(event)), 0xffffff);
    const circle = payload => clayTree([{tag: 300, name: 'RNSVGSvgView', props: {width: 100, height: 100, vbWidth: 50, vbHeight: 50},
      children: [{tag: 302, name: 'RNSVGCircle', props: {cx: 20, cy: 20, r: 10, propList: ['fill'], fill: {type: 0, payload}}}]}]);
    write({type: 'commit', revision: revision + 1, tree: circle(0xffff0000 | 0)});
    const expectSvg = async (color, message) => {
      let pixel;
      for (let i = 0; i < 60; i++) {
        await delay(15);
        pixel = await sample(40, 40, event => assert.ok(['layout', 'animated'].includes(event.type)));
        if (pixel === color) return;
      }
      assert.equal(pixel, color, message);
    };
    await expectSvg(0xff0000, 'Expected the SVG on the first commit without a resize or subsequent commit');
    write({type: 'commit', revision: revision + 2, tree: circle(0xff00ff00 | 0)});
    for (;;) {
      const event = await next();
      if (event.type === 'animated') continue;
      assert.equal(event.type, 'layout');
      assert.equal(event.revision, revision + 2);
      assert.equal(event.svg, true);
      break;
    }
    if (process.platform !== 'win32') {
      process.kill(host.pid, 'SIGSTOP');
      try { await delay(110); } finally { process.kill(host.pid, 'SIGCONT'); }
    }
    await expectSvg(0x00ff00, 'Expected updated SVG content after a stalled frame');
    host.stdin.end();
    assert.deepEqual(await closed, [0, null]);
    console.log('Clay: native opacity and translation reached the final pixel without JS frame callbacks');
  } finally {
    host.kill();
    await surface.close();
  }
}
