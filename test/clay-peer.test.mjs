import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

function fixture(endpoints = ['127.0.0.1', '127.0.0.1']) {
  const events = [];
  const module = {};
  const source = readFileSync(new URL('../examples/rustra-peer/adapter.js', import.meta.url), 'utf8');
  const load = new Function('module', 'require', 'setInterval', 'clearInterval', source);
  let tick;
  load(module, name => {
    assert.equal(name, 'react-native');
    return {DeviceEventEmitter: {emit: (event, data) => events.push([event, data])}};
  }, callback => (tick = callback), () => { tick = null; });
  let queue = [];
  const attempts = [];
  const api = module.exports((name, {operation, room}) => {
    assert.equal(name, 'linuxPeer');
    if (operation === 'endpoints') return {json: JSON.stringify(endpoints)};
    if (operation === 'connect') attempts.push(room);
    if (operation === 'connect' && room === 'BAD-ABC') throw new Error('Wrong room');
    return {json: JSON.stringify(operation === 'poll' ? queue : null)};
  }, false);
  api.addListener();
  return {api, events, attempts, poll(...messages) { queue = messages; tick(); }, active: () => !!tick};
}

test('PeerCall reports immediate and delayed join failures even for fire-and-forget callers', async () => {
  const {api, events, poll, active} = fixture();
  api.connectToHost('127.0.0.1', 8888, 'BAD-ABC');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(active(), false);
  await api.connectToHost('127.0.0.1', 8888, 'ABC-234');
  poll(['disconnected', 'Timed out']);
  assert.equal(active(), false);
  assert.deepEqual(events.map(([key, data]) => [key, data.state ?? data.message]), [
    ['PeerCall:connectionState', 'failed'], ['PeerCall:error', 'Wrong room'],
    ['PeerCall:connectionState', 'connecting'],
    ['PeerCall:connectionState', 'failed'], ['PeerCall:error', 'Timed out'],
  ]);
  await assert.rejects(api.connectToHost('127.0.0.1', 8888, 'BAD-ABC'), /Wrong room/);
});

test('paired sessions use the configured remote address and reject other destinations', async () => {
  const {api, attempts, poll, events} = fixture(['100.64.0.1', '100.64.0.2']);
  assert.equal(await api.getLocalIpAddress(), '100.64.0.1');
  await assert.rejects(api.connectToHost('100.64.0.3', 8888, 'ABC-234'), /configured peer/);
  assert.deepEqual(attempts, []);
  await api.connectToHost('100.64.0.2', 8888, 'ABC-234');
  poll(['connected', {deviceName: 'Remote', roomId: 'ABC-234'}], ['incoming']);
  assert.equal(events.at(-2)[1].peerIp, '100.64.0.2');
  assert.equal(events.at(-1)[1].callerIp, '100.64.0.2');
  assert.deepEqual(attempts, ['ABC-234']);
});

test('duplicate room taps preserve the pending connection, polling and retry', async () => {
  const {api, events, attempts, poll, active} = fixture();
  const join = room => api.connectToHost('127.0.0.1', 8888, room);
  join('ABC-234');
  join('ABC-234');
  await assert.rejects(join('ABC-235'), /Disconnect/);
  assert.equal(active(), true);
  poll(['connected', {deviceName: 'Host', roomId: 'ABC-234'}]);
  await join('ABC-234');
  assert.deepEqual(attempts, ['ABC-234']);
  assert.deepEqual(events.map(([, data]) => data.state), ['connecting', 'connected']);
  poll(['disconnected', 'Peer closed']);
  assert.equal(active(), false);
  await join('ABC-235');
  assert.deepEqual(attempts, ['ABC-234', 'ABC-235']);
  assert.equal(active(), true);
});

test('PeerCall rejecting an incoming call ends it locally; only the caller gets callRejected', async () => {
  const {api, events, poll} = fixture();
  await api.connectToHost('127.0.0.1', 8888, 'ABC-234');
  poll(['connected', {deviceName: 'Host', roomId: 'ABC-234'}], ['incoming']);
  await api.rejectCall();
  assert.equal(events.at(-1)[0], 'PeerCall:callEnded');
  await api.startVideoCall();
  poll(['rejected']);
  assert.equal(events.at(-1)[0], 'PeerCall:callRejected');
  poll(['disconnected', 'Peer closed']);
  assert.equal(events.at(-1)[1].state, 'disconnected');
  assert.ok(!events.some(([key]) => key === 'PeerCall:error'));
});
