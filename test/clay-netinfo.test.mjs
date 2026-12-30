import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../examples/rustra-netinfo/adapter.js', import.meta.url), 'utf8');
const event = 'netInfo.networkStatusDidChange';

test('NetInfo refresh between polls cannot hide a return to the previous link', async () => {
  const events = [];
  const module = {};
  let poll;
  const load = new Function('module', 'require', 'setInterval', 'clearInterval', source);
  load(module, () => ({DeviceEventEmitter: {emit: (name, data) => {
    assert.equal(name, event);
    events.push(data);
  }}}), tick => {
    assert.equal(poll, undefined);
    return poll = tick;
  }, tick => {
    assert.equal(tick, poll);
    poll = undefined;
  });
  let kind = 'wifi';
  const api = module.exports((name, {requested}) => {
    assert.equal(name, 'linuxNetworkLink');
    return {kind: requested && requested !== kind ? 'none' : kind, address: '192.0.2.1'};
  });
  api.addListener(event);
  api.addListener(event);
  poll();
  assert.equal(events[0].details.ssid, null);
  assert.equal(typeof events[0].details.isConnectionExpensive, 'boolean');
  assert.equal((await api.getCurrentState('ethernet')).isConnected, false);
  poll();
  assert.equal(events.length, 1);
  kind = 'none';
  assert.equal((await api.getCurrentState()).isConnected, false);
  kind = 'wifi';
  api.removeListeners(1);
  poll();
  assert.deepEqual(events.map(state => state.type), ['wifi', 'wifi']);
  api.removeListeners(1);
  assert.equal(poll, undefined);
  api.addListener(event);
  poll();
  assert.equal(events.length, 3);
  api.removeListeners(1);
  assert.equal(poll, undefined);
});
