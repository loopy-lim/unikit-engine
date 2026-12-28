import React, {useEffect, useState} from 'react';
import {AppRegistry, DeviceEventEmitter, Text, TurboModuleRegistry, View} from 'react-native';
import base from './base';

const original = Object.hasOwn(globalThis, 'originalWebSocket');
const QUERY = '?fixture=privateMarker';
const SECRET = 'privateBodyMarker';
const METHODS = {connect: 4, send: 2, sendBinary: 2, ping: 1, close: 3, addListener: 1, removeListeners: 1};
const EVENTS = ['websocketOpen', 'websocketMessage', 'websocketClosed', 'websocketFailed'];
let epoch = 0, errors = 0, closed = 0, stale = false;
const GLYPHS = Array.from('가나다라마바사😀아자차카타파하힣ＡＢａｂ12漢字🙂');
const CLIENT = '클라이언트 종료 😀';
const ALPHA = '알파 종료';
const SERVER = '서버 종료 😀';
const BYE = '안녕히 가세요 😀';
const url = (origin, name) => `${origin}/${name}${QUERY}`;
const digits = data => Array.from(new Uint8Array(data));
const flow = (count, closed = true) => ['open', ...Array(count).fill('message'), ...(closed ? ['close'] : [])].join(',');
const cat = parts => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  parts.reduce((offset, part) => (out.set(part, offset), offset + part.length), 0);
  return out;
};
const text = count => Array.from({length: count}, (_, i) => GLYPHS[(i * 7 + 3) % GLYPHS.length]).join('');
const bytes = count => {
  const out = new Uint8Array(count);
  let state = count;
  for (let i = 0; i < count; i++) {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    out[i] = state >>> 23;
  }
  return out;
};
const HELLO = `${SECRET} 안녕😀`;
const TEXTS = [text(9), text(60), text(24000), text(70) + text(40) + text(9)];
const CHUNKS = [bytes(5), bytes(130), bytes(70000), cat([bytes(40), bytes(30)])];
const backing = Uint8Array.from({length: 24}, (_, i) => (i * 11 + 3) & 255);
const VIEWS = [
  Uint8Array.of(0, 1, 127, 128, 255), backing.subarray(5, 12), new Uint16Array(backing.buffer, 14, 2),
  new Int32Array(backing.buffer, 16, 1), new DataView(backing.buffer, 9, 5), new Uint8Array(backing.buffer, 20),
];
const VIEW_BYTES = VIEWS.map(view => Array.from(new Uint8Array(view.buffer, view.byteOffset, view.byteLength)));
const LIVE = {ready: 1, protocol: value => !value, binaryType: 'arraybuffer'};

function settle(record, test) {
  return new Promise(resolve => {
    const finish = hung => {
      clearTimeout(guard);
      record.waiters.delete(check);
      record.hung = record.hung || hung;
      resolve(record);
    };
    const check = () => {
      if (test(record)) finish(false);
    };
    const guard = setTimeout(() => finish(true), 6000);
    record.waiters.add(check);
    check();
  });
}

function connect(target, protocols, {added = false, probe, arrive} = {}) {
  const record = {events: [], messages: [], close: null, waiters: new Set(), ws: null, hung: false, threw: null, opened: false};
  const receive = (type, event) => {
    record.events.push(type);
    if (type === 'message') {
      record.messages.push(event.data);
      if (arrive) arrive(record);
    }
    if (type === 'close') record.close = {code: event.code, reason: event.reason};
    for (const check of record.waiters) check();
  };
  try {
    record.ws = new WebSocket(target, protocols);
    record.ws.binaryType = 'arraybuffer';
    record.probe = probe && probe(record.ws);
  } catch {
    record.threw = 'construct';
    return Promise.resolve(record);
  }
  for (const type of ['open', 'error', 'message', 'close']) {
    const listener = event => receive(type, event);
    if (added) record.ws.addEventListener(type, listener);
    else record.ws[`on${type}`] = listener;
  }
  return settle(record, item => item.events.length).then(() => {
    record.opened = record.events[0] === 'open';
    return record;
  });
}

function facts(record) {
  const buffers = record.messages.filter(data => typeof data !== 'string' && data instanceof ArrayBuffer);
  return {
    events: record.events.join(','),
    kinds: record.messages.map(data => typeof data === 'string' ? 'text' : data instanceof ArrayBuffer ? 'buffer' : 'other'),
    texts: record.messages.filter(data => typeof data === 'string'),
    buffers: buffers.map(digits),
    code: record.close && record.close.code,
    reason: record.close && record.close.reason,
    ready: record.ws?.readyState,
    protocol: record.ws?.protocol,
    binaryType: record.ws?.binaryType,
    url: record.ws?.url,
  };
}

function verdict(record, want) {
  const seen = {...facts(record), ...record.probe};
  const failed = Object.entries(want).filter(([key, expected]) => typeof expected === 'function' ? !expected(seen[key], record) : JSON.stringify(seen[key]) !== JSON.stringify(expected));
  return [record.threw && 'threw', record.hung && 'hung', ...failed.map(([key]) => key)].filter(Boolean).join(' ') || null;
}

async function refused(record) {
  if (record.threw) return `threw ${record.threw}`;
  await settle(record, item => item.close);
  return verdict(record, {events: 'error,close', code: 1006, ready: 3}) ? 'refused' : 'denied';
}

function landed(record, label = 'open') {
  return record.threw ? `threw ${record.threw}` : record.opened ? null : label;
}

async function exchange(name, want, send) {
  const record = await connect(url(base.loop, name));
  const outcome = landed(record);
  if (outcome) return outcome;
  await send(record);
  record.ws.close();
  await settle(record, item => item.close);
  return verdict(record, {...want, code: 1000, reason: '', ready: 3});
}

const mirror = count => async record => {
  await settle(record, item => item.messages.length >= count);
  for (const data of record.messages) record.ws.send(data);
};

const steps = [
  ['native', async () => {
    if (original || Object.hasOwn(globalThis, 'originalWebSocket')) return 'alias';
    const native = TurboModuleRegistry.get('WebSocketModule');
    return Object.entries(METHODS).every(([name, arity]) => native?.[name]?.length === arity) ? null : 'module';
  }],
  ['connecting', async () => {
    const target = url(base.loop, 'hello');
    const record = await connect(target, undefined, {probe: ws => {
      const constants = [ws.CONNECTING, ws.OPEN, ws.CLOSING, ws.CLOSED, WebSocket.CONNECTING, WebSocket.OPEN, WebSocket.CLOSING, WebSocket.CLOSED].join() === '0,1,2,3,0,1,2,3';
      let thrown;
      try {
        ws.send(HELLO);
      } catch (error) {
        thrown = error;
      }
      return {constants, send: thrown instanceof Error && thrown.name === 'Error' && thrown.message === 'INVALID_STATE_ERR' && thrown.code === undefined};
    }});
    if (!record.opened) return refused(record);
    record.ws.send(HELLO);
    record.ws.send(CHUNKS[0]);
    await settle(record, item => item.messages.length >= 2);
    const live = verdict(record, {...LIVE, url: target, constants: true, send: true, events: flow(2, false), kinds: ['text', 'buffer'], texts: [HELLO], buffers: [digits(CHUNKS[0])]});
    if (live) return live;
    record.ws.close(4000, CLIENT);
    const closing = record.ws.readyState === 2;
    await settle(record, item => item.close);
    const closed = verdict(record, {events: flow(2), code: 4000, reason: CLIENT, ready: 3});
    return closed || (closing ? null : 'closing');
  }],
  ['pair', async () => {
    const order = [];
    const [alpha, beta] = await Promise.all([
      connect(url(base.loop, 'a'), undefined, {arrive: () => order.push('a')}),
      connect(url(base.loop, 'b'), undefined, {added: true, arrive: record => {
        order.push('b');
        if (record.messages.length === 1) record.ws.send('release');
      }}),
    ]);
    const outcome = landed(alpha) || landed(beta);
    if (outcome) return outcome;
    const one = `${SECRET} 알파 하나😀`, two = `${SECRET} 베타 하나😀`, last = `${SECRET} 알파 셋`, again = `${SECRET} 베타 둘`;
    alpha.ws.send(one);
    beta.ws.send(two);
    beta.ws.send(CHUNKS[3]);
    alpha.ws.send(CHUNKS[0]);
    alpha.ws.send(last);
    await Promise.all([settle(alpha, item => item.messages.length >= 3), settle(beta, item => item.messages.length >= 2)]);
    const live = verdict(alpha, {...LIVE, events: flow(3, false), kinds: ['text', 'buffer', 'text'], texts: [one, last], buffers: [digits(CHUNKS[0])]})
      || verdict(beta, {...LIVE, events: flow(2, false), kinds: ['text', 'buffer'], texts: [two], buffers: [digits(CHUNKS[3])]});
    if (live) return live;
    if (order[0] !== 'b') return 'order';
    alpha.ws.close(4000, ALPHA);
    await settle(alpha, item => item.close);
    const closed = verdict(alpha, {events: flow(3), code: 4000, reason: ALPHA, ready: 3});
    if (closed) return closed;
    beta.ws.send(again);
    await settle(beta, item => item.messages.length >= 3);
    beta.ws.close();
    await settle(beta, item => item.close);
    return verdict(beta, {events: flow(3), texts: [two, again], buffers: [digits(CHUNKS[3])], code: 1000, reason: '', ready: 3});
  }],
  ['duplex', () => {
    const pushed = Array.from({length: 5}, (_, i) => `push-${i}`);
    const sent = Array.from({length: 1024}, (_, i) => `frame-${i}`);
    const texts = [...pushed, 'pong', ...sent];
    return exchange('duplex', {events: flow(texts.length), texts}, async record => {
      record.ws.send('begin');
      const end = performance.now() + 550;
      while (performance.now() < end) {}
      record.ws.send('resume');
      await settle(record, item => item.messages.length === pushed.length + 1 || item.close);
      if (record.messages.at(-1) !== 'pong') return;
      for (const item of sent) record.ws.send(item);
      record.ws.ping();
      await settle(record, item => item.messages.length === texts.length || item.close);
    });
  }],
  ['protocol', async () => {
    const target = url(base.loop, 'proto');
    const record = await connect(target, ['fixture.two', 'fixture.one']);
    const outcome = landed(record);
    if (outcome) return outcome;
    const label = `${SECRET} 하위 프로토콜`;
    record.ws.send(label);
    await settle(record, item => item.close);
    return verdict(record, {...LIVE, url: target, events: flow(1), kinds: ['text'], texts: [label], protocol: 'fixture.one', code: 4001, reason: SERVER, ready: 3});
  }],
  ['unicode', () => exchange('text', {events: flow(TEXTS.length), kinds: Array(TEXTS.length).fill('text'), texts: TEXTS}, mirror(TEXTS.length))],
  ['binary', () => exchange('bytes', {events: flow(CHUNKS.length), kinds: Array(CHUNKS.length).fill('buffer'), buffers: CHUNKS.map(digits)}, mirror(CHUNKS.length))],
  ['views', () => exchange('views', {events: flow(VIEWS.length), kinds: Array(VIEWS.length).fill('buffer'), buffers: VIEW_BYTES}, async record => {
    VIEWS.forEach(view => record.ws.send(view));
    await settle(record, item => item.messages.length >= VIEWS.length);
  })],
  ['close', async () => {
    const coded = await connect(url(base.loop, 'bye'));
    const outcome = landed(coded);
    if (outcome) return outcome;
    coded.ws.close(4321, BYE);
    const closing = coded.ws.readyState === 2;
    await settle(coded, item => item.close);
    const first = verdict(coded, {events: flow(0), code: 4321, reason: BYE, ready: 3});
    if (first || !closing) return first || 'closing';
    const plain = await connect(url(base.loop, 'plain'));
    const next = landed(plain);
    if (next) return next;
    plain.ws.close();
    plain.ws.close();
    await settle(plain, item => item.close);
    return verdict(plain, {events: flow(0), code: 1000, reason: '', ready: 3});
  }],
  ['denied', async () => {
    const records = await Promise.all(Array.from({length: 24}, (_, index) => connect(url(base.other, index % 2 ? 'a' : 'b'))));
    await Promise.all(records.filter(record => !record.threw && !record.opened).map(record => settle(record, item => item.close)));
    return records.some(record => record.threw || record.opened || verdict(record, {events: 'error,close', code: 1006, ready: 3})) ? 'reached decoy' : null;
  }],
];

function hold(name, owner) {
  const ws = new WebSocket(url(base.loop, name));
  ws.onmessage = () => { stale = true; };
  ws.onerror = () => {
    if (owner !== epoch) stale = true;
    errors++;
    if (name === 'pending') hold('retry', owner);
  };
  ws.onclose = event => {
    if (owner !== epoch || event.code !== 1006) stale = true;
    closed++;
  };
  return ws;
}

function App() {
  const [result, setResult] = useState('start');
  useEffect(() => {
    const owner = ++epoch;
    function pending(label) {
      if (stale || errors !== 3 * (owner - 1) || errors !== closed || EVENTS.some(name => DeviceEventEmitter.listenerCount(name))) {
        setResult('FAIL retirement');
        return;
      }
      const ws = hold('pending', owner);
      ws.onopen = () => {
        const active = ws.readyState === 1 && EVENTS.every(name => DeviceEventEmitter.listenerCount(name) === 1);
        setResult(active ? label : 'FAIL pending');
      };
    }
    if (owner > 1) {
      pending(`restart ${owner}`);
      return () => hold('unmount', owner);
    }
    (async () => {
      const marks = [];
      for (const [mark, step] of steps) {
        setResult([...marks, `>${mark}`].join(' '));
        let outcome;
        try {
          outcome = await step();
        } catch {
          outcome = 'exception';
        }
        if (outcome === 'denied') {
          setResult('denied');
          return;
        }
        if (outcome) {
          setResult(`FAIL ${mark} ${outcome}`);
          return;
        }
        marks.push(mark);
      }
      pending(`PASS ${marks.join(' ')}`);
    })();
    return () => hold('unmount', owner);
  }, []);
  return <View style={{backgroundColor: 'white', flex: 1}}>
    <Text style={{fontSize: 18, padding: 16}}>{`A Sockets ${result}`}</Text>
  </View>;
}
AppRegistry.registerComponent('Sockets', () => App);
