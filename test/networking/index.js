import React, {useEffect, useState} from 'react';
import {AppRegistry, DeviceEventEmitter, Text, View} from 'react-native';
import base from './base';

const QUERY = '?fixture=privateMarker';
const TYPE = 'text/plain; charset=UTF-8';
const UNICODE = '한글😀 응답';
const MISSING = '없는 경로';
const POSTED = '한글 post 😀';
const FRESH = '새 요청';
const STREAM = 'a한글😀z';
const STREAM_LENGTH = 12;
const JSON_BODY = '{"count":3,"items":["한글","😀"],"ok":true}';
const CANCEL_WANT = {events: 'progress,abort,loadend', states: '1234', progress: (_, record) => record.progress.length === 1};
const OK = {events: 'load,loadend', states: '1234', ready: 4};
const url = (origin, name) => `${origin}/${name}${QUERY}`;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let cancelledRequest;
let epoch = 0;
let errors = 0;
let completions = 0;
let stale = false;
const subscriptions = ['didSendNetworkData', 'didReceiveNetworkResponse', 'didReceiveNetworkData',
  'didReceiveNetworkIncrementalData', 'didReceiveNetworkDataProgress', 'didCompleteNetworkResponse'];

function hold(name, owner) {
  const xhr = new XMLHttpRequest();
  xhr.open('GET', url(base.loop, name));
  xhr.onerror = () => {
    if (owner !== epoch) stale = true;
    errors++;
    if (name === 'pending') hold('retry', owner);
  };
  xhr.onloadend = () => {
    if (owner !== epoch) stale = true;
    completions++;
  };
  xhr.send();
}

function send(method, target, {body, header, timeout = 0, track = true, responseType = '', onprogress, abortNow} = {}) {
  return new Promise(resolve => {
    const record = {xhr: null, events: [], states: [], progress: [], threw: null, hung: false, ms: 0};
    const started = Date.now();
    let sending = true;
    const finish = () => {
      if (sending) record.early = true;
      clearTimeout(guard);
      record.ms = Date.now() - started;
      resolve(record);
    };
    const guard = setTimeout(() => {
      record.hung = true;
      finish();
    }, 6000);
    const note = type => record.events.push(type);
    try {
      const xhr = new XMLHttpRequest();
      record.xhr = xhr;
      if (track) xhr.onreadystatechange = () => record.states.push(xhr.readyState);
      for (const type of ['load', 'error', 'abort', 'timeout']) xhr[`on${type}`] = () => note(type);
      xhr.onloadend = () => {
        note('loadend');
        finish();
      };
      if (onprogress) {
        xhr.onprogress = event => {
          record.progress.push({loaded: event.loaded, total: event.total, computable: event.lengthComputable, text: xhr.responseText});
          note('progress');
          onprogress(xhr);
        };
      }
      xhr.open(method, target);
      for (const [name, value] of Object.entries(header || {})) xhr.setRequestHeader(name, value);
      xhr.timeout = timeout;
      xhr.responseType = responseType;
      xhr.send(body);
      sending = false;
      if (abortNow) xhr.abort();
    } catch {
      record.threw = 'request';
      finish();
    }
  });
}

function facts(record) {
  const xhr = record.xhr;
  return {
    events: record.events.join(','),
    states: record.states.filter((state, i, all) => i === 0 || state !== all[i - 1]).join(''),
    ready: xhr.readyState,
    status: xhr.status,
    type: xhr.getResponseHeader('content-type'),
    fixture: xhr.getResponseHeader('x-fixture'),
    absent: xhr.getResponseHeader('x-absent'),
    cookie: xhr.getResponseHeader('set-cookie'),
    all: xhr.getAllResponseHeaders(),
    text: xhr.responseType === '' ? xhr.responseText : null,
    parsed: xhr.responseType === 'json' ? JSON.stringify(xhr.response) : null,
    bytes: xhr.responseType === 'arraybuffer' ? new Uint8Array(xhr.response).join(',') : null,
    ms: record.ms,
    progress: record.progress,
  };
}

function verdict(record, want) {
  const seen = facts(record);
  const failed = Object.entries(want).filter(([key, expected]) =>
    typeof expected === 'function' ? !expected(seen[key], record) : seen[key] !== expected);
  const detail = [record.early && 'sync', record.hung && 'hung', ...failed.map(([key]) => key)].filter(Boolean).join(' ');
  return detail || null;
}

async function plain(name, want, {method = 'GET', origin = base.loop, ...options} = {}) {
  const record = await send(method, url(origin, name), options);
  return record.threw === null ? verdict(record, want) : `threw ${record.threw}`;
}

async function stream() {
  const record = await send('GET', url(base.loop, 'stream'), {onprogress: () => {}});
  if (record.threw !== null) return `threw ${record.threw}`;
  const marks = record.progress;
  const loaded = marks.map(mark => mark.loaded);
  const total = STREAM_LENGTH;
  const incremental = marks.length >= 2 && loaded[loaded.length - 1] === total && loaded.some(value => value < total)
    && marks.every((mark, i) => mark.computable && mark.total === total && mark.loaded > (loaded[i - 1] ?? 0)
      && STREAM.startsWith(mark.text) && !mark.text.includes('�'))
    && marks.some(mark => mark.text.length > 0 && mark.text.length < STREAM.length);
  const events = 'progress,'.repeat(marks.length) + 'load,loadend';
  return verdict(record, {events, states: '1234', ready: 4, status: 200, text: STREAM, progress: () => incremental});
}

async function cancel() {
  let aborted = false;
  cancelledRequest = null;
  const record = await send('GET', url(base.loop, 'cancel'), {onprogress: xhr => {
    if (!aborted) {
      aborted = true;
      xhr.abort();
    }
  }});
  cancelledRequest = record;
  if (record.threw !== null) return `threw ${record.threw}`;
  const live = verdict(record, CANCEL_WANT);
  if (live) return live;
  await wait(2000);
  return verdict(record, CANCEL_WANT);
}

async function fresh() {
  const outcome = await plain('fresh', {...OK, status: 200, type: TYPE, text: FRESH});
  const stale = cancelledRequest && verdict(cancelledRequest, CANCEL_WANT);
  return [outcome, stale].filter(Boolean).join(' ') || null;
}

async function burst() {
  const results = await Promise.all(Array.from({length: 80}, (_, index) => {
    const abortNow = index % 4 === 2;
    return plain('forbidden', {
      events: abortNow ? 'abort,loadend' : 'error,loadend', ready: abortNow ? 0 : 4, status: 0,
    }, {origin: base.other, abortNow});
  }));
  return results.find(Boolean);
}

const steps = [
  ['unicode', async () => {
    const record = await send('GET', url(base.loop, 'unicode'));
    if (record.threw !== null) return `threw ${record.threw}`;
    if (!verdict(record, {events: 'error,loadend', states: '14', ready: 4, status: 0})) return 'denied';
    return verdict(record, {
      ...OK, status: 200, type: TYPE, text: UNICODE, fixture: 'network-1', absent: null,
      cookie: null, all: value => value.includes('x-fixture: network-1\r\n') && !value.toLowerCase().includes('set-cookie'),
    });
  }],
  ['404', () => plain('missing', {...OK, status: 404, type: TYPE, text: MISSING})],
  ['json', () => plain('json', {events: 'load,loadend', ready: 4, status: 200, type: 'application/json; charset=UTF-8',
    parsed: JSON_BODY}, {track: false, responseType: 'json'})],
  ['binary', () => plain('bytes', {...OK, status: 200, bytes: '0,1,127,128,255'}, {responseType: 'arraybuffer'})],
  ['post', () => plain('echo', {...OK, status: 200, type: TYPE, text: POSTED},
    {method: 'POST', body: POSTED, header: {'Content-Type': TYPE}})],
  ['upload', () => plain('upload', {...OK, status: 200, bytes: '0,255,128'},
    {method: 'PUT', body: new Uint8Array([1, 0, 255, 128, 2]).subarray(1, 4), responseType: 'arraybuffer'})],
  ['stream', stream],
  ['timeout', () => plain('slow', {events: 'timeout,loadend', states: '124', ready: 4, status: 200,
    ms: value => value >= 300 && value < 1500}, {timeout: 400})],
  ['cancel', cancel],
  ['fresh', fresh],
  ['denied', burst],
];

function App() {
  const [result, setResult] = useState('start');
  useEffect(() => {
    const owner = ++epoch;
    if (owner > 1) {
      if (stale || errors !== 3 * (owner - 1) || completions !== errors || subscriptions.some(name => DeviceEventEmitter.listenerCount(name))) {
        setResult('FAIL retirement');
        return;
      }
      hold('pending', owner);
      setResult(`restart ${owner}`);
      return () => hold('cleanup', owner);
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
      try {
        hold('pending', owner);
      } catch {
        setResult('FAIL pending');
        return;
      }
      setResult(`PASS ${marks.join(' ')}`);
    })();
    return () => hold('cleanup', owner);
  }, []);
  return <View style={{backgroundColor: 'white', flex: 1}}>
    <Text style={{fontSize: 20, padding: 16}}>{`A Networking ${result}`}</Text>
  </View>;
}
AppRegistry.registerComponent('Networking', () => App);
