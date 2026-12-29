import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const init = readFileSync(new URL('../runtime/portable/init.js', import.meta.url), 'utf8');

function clock(now = 100) {
  const alarms = [];
  const animations = [];
  const api = {
    nativeModuleProxy: {},
    nativePerformanceNow: () => now,
    __unikitScheduleFrame(delay, animation) {
      alarms.push(Math.max(0, delay));
      animations.push(animation);
    },
  };
  runInNewContext(init, api);
  return {api, alarms, animations, tick(ms) { now += ms; api.__frame(now); }};
}

test('only pending animation callbacks request frame priority, including nested and cancelled frames', () => {
  const {api, alarms, animations, tick} = clock(0);
  api.setTimeout(() => {}, 0);
  const cancelled = api.requestAnimationFrame(assert.fail);
  api.cancelAnimationFrame(cancelled);
  assert.deepEqual(animations, [false, true, false]);
  api.requestAnimationFrame(() => api.requestAnimationFrame(() => {}));
  tick(8);
  assert.equal(animations.at(-1), true);
  tick(8);
  assert.equal(animations.at(-1), false);
  assert.equal(alarms.at(-1), Infinity);
  api.cancelAnimationFrame(api.requestAnimationFrame(assert.fail));
  assert.deepEqual(animations.slice(-2), [true, false]);
  assert.equal(alarms.at(-1), Infinity);
});

test('idle callbacks run after frames, respect cancellation and defer nested work', () => {
  const {api, tick} = clock();
  const {requestIdleCallback, cancelIdleCallback} = api.nativeModuleProxy.NativeIdleCallbacksCxx;
  const order = [];
  cancelIdleCallback(requestIdleCallback(assert.fail));
  requestIdleCallback(deadline => {
    order.push('idle');
    assert.ok(deadline.timeRemaining() > 0);
    requestIdleCallback(() => order.push('nested'));
  });
  requestIdleCallback(deadline => {
    assert.equal(deadline.didTimeout, true);
    assert.equal(deadline.timeRemaining(), 0);
    order.push('expired');
  }, {timeout: 2});
  api.requestAnimationFrame(() => order.push('frame'));
  tick(16);
  assert.deepEqual(order, ['frame', 'idle', 'expired']);
  tick(16);
  assert.deepEqual(order, ['frame', 'idle', 'expired', 'nested']);
});

test('a frame preempts the next timer and cancellation restores the remaining deadline', () => {
  const {api, alarms, tick} = clock();
  const calls = [];
  api.setTimeout(value => calls.push(value), 100, 'end');
  const early = api.setTimeout(assert.fail, 30);
  api.clearTimeout(early);
  const frame = api.requestAnimationFrame(assert.fail);
  api.cancelAnimationFrame(frame);
  assert.deepEqual(alarms, [100, 30, 100, 0, 100]);
  tick(99);
  assert.deepEqual(calls, []);
  assert.equal(alarms.at(-1), 1);
  tick(1);
  assert.deepEqual(calls, ['end']);
  assert.equal(alarms.at(-1), Infinity);
});

test('interval cancellation and nested callbacks schedule only the next required frame', () => {
  const {api, alarms, tick} = clock();
  const calls = [];
  const repeat = api.setInterval(() => {
    calls.push('timer');
    if (calls.length === 2) {
      api.clearInterval(repeat);
      api.requestAnimationFrame(t => {
        calls.push(t);
        api.setTimeout(() => calls.push('later'), 0);
      });
    }
  }, 50);
  tick(50);
  tick(50);
  assert.deepEqual(calls, ['timer', 'timer']);
  tick(8);
  assert.deepEqual(calls, ['timer', 'timer', 208]);
  tick(8);
  assert.deepEqual(calls, ['timer', 'timer', 208, 'later']);
  assert.deepEqual(alarms, [50, 50, 0, 0, Infinity]);
});
