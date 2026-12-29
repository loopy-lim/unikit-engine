import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, join, resolve} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createContext, runInContext} from 'node:vm';
import {createPerformance} from '../src/rust-performance.mjs';

function host(memory) {
  const state = {clock: 0, tasks: [], memory};
  state.native = createPerformance(() => state.clock, task => state.tasks.push(task), memory);
  state.flush = () => { while (state.tasks.length) state.tasks.shift()(); };
  return state;
}
const names = entries => entries.map(entry => entry.name);

test('marks and measures accumulate per name; getMarkTime reads the latest mark and the timeline sorts by start then duration', () => {
  const {native} = host();
  assert.equal(native.getMarkTime('boot'), null);
  native.reportMark('boot', 12, {detail: 'ignored'});
  native.reportMark('boot', 4);
  native.reportMark('frame', 4);
  native.reportMeasure('load', 4, 8);
  native.reportMeasure('idle', 4, 2);
  assert.equal(native.getMarkTime('boot'), 4);
  assert.deepEqual(native.getEntries(), [
    {name: 'boot', entryType: 1, startTime: 4, duration: 0},
    {name: 'frame', entryType: 1, startTime: 4, duration: 0},
    {name: 'idle', entryType: 2, startTime: 4, duration: 2},
    {name: 'load', entryType: 2, startTime: 4, duration: 8},
    {name: 'boot', entryType: 1, startTime: 12, duration: 0},
  ]);
  assert.deepEqual(names(native.getEntriesByType(1)), ['boot', 'frame', 'boot']);
  assert.deepEqual(names(native.getEntriesByType(2)), ['idle', 'load']);
  assert.deepEqual(names(native.getEntriesByName('boot')), ['boot', 'boot']);
  assert.deepEqual(names(native.getEntriesByName('boot', 1)), ['boot', 'boot']);
  assert.deepEqual(names(native.getEntriesByName('boot', null)), ['boot', 'boot']);
  assert.deepEqual(names(native.getEntriesByName('idle', null)), ['idle']);
  assert.deepEqual(names(native.getEntriesByName('missing')), []);
  for (const type of [3, 4, 5, 99]) {
    assert.deepEqual(native.getEntriesByName('boot', type), []);
    assert.deepEqual(native.getEntriesByType(type), []);
  }
  assert.deepEqual(names(native.getEntriesByName('boot', 2)), []);
  native.getEntries()[0].startTime = 99;
  native.getEntriesByName('boot')[0].name = 'changed';
  assert.equal(native.getEntries()[0].startTime, 4);
  assert.equal(native.getMarkTime('boot'), 4);
});

test('clearMarks and clearMeasures drop one name or everything, and an empty name only drops empty-named entries', () => {
  const {native} = host();
  for (const name of ['a', 'b', '']) native.reportMark(name, 1);
  native.reportMeasure('a', 1, 1);
  native.reportMeasure('b', 2, 1);
  native.clearMarks('a');
  assert.equal(native.getMarkTime('a'), null);
  assert.deepEqual(names(native.getEntriesByType(1)), ['b', '']);
  native.clearMarks('');
  assert.deepEqual(names(native.getEntriesByType(1)), ['b']);
  native.clearMarks();
  assert.deepEqual(names(native.getEntriesByType(1)), []);
  native.clearMeasures('b');
  assert.deepEqual(names(native.getEntriesByType(2)), ['a']);
  native.clearMeasures(null);
  assert.deepEqual(native.getEntries(), []);
});

test('observers receive observed types asynchronously, coalesced per batch and in registration order', () => {
  const {native, tasks, flush} = host();
  const order = [];
  const first = native.createObserver(() => order.push('first:' + names(native.takeRecords(first, true))));
  const second = native.createObserver(() => order.push('second:' + names(native.takeRecords(second, true))));
  native.observe(first, {type: 1});
  native.observe(second, {entryTypes: [1, 2]});
  native.reportMark('a', 1);
  native.reportMeasure('m', 1, 1);
  native.reportMark('b', 2);
  assert.deepEqual(order, []);
  assert.equal(tasks.length, 2);
  native.reportMark('c', 0);
  assert.equal(tasks.length, 2);
  flush();
  assert.deepEqual(order, ['first:c,a,b', 'second:c,a,m,b']);
  assert.equal(tasks.length, 0);
  native.reportMark('d', 3);
  flush();
  assert.deepEqual(order.slice(2), ['first:d', 'second:d']);
});

test('takeRecords drains pending entries in insertion order, turns the pending notification into an empty one and sorts only on request', () => {
  const {native, tasks, flush} = host();
  const calls = [];
  const handle = native.createObserver(() => calls.push(names(native.takeRecords(handle, true))));
  native.observe(handle, {type: 1});
  native.reportMark('b', 2);
  native.reportMark('a', 1);
  assert.deepEqual(names(native.takeRecords(handle, false)), ['b', 'a']);
  assert.deepEqual(native.takeRecords(handle, true), []);
  flush();
  assert.deepEqual(calls, [[]]);
  native.reportMark('c', 3);
  native.reportMark('d', 2);
  assert.equal(tasks.length, 1);
  flush();
  assert.deepEqual(calls.at(-1), ['d', 'c']);
  assert.deepEqual(names(native.takeRecords(handle, false)), []);
});

test('buffered observe replays that type only, single-type observes accumulate and entryTypes replaces the set', () => {
  const {native, tasks, flush} = host();
  native.reportMark('m1', 2);
  native.reportMark('m2', 1);
  native.reportMeasure('x', 3, 1);
  const calls = [];
  const handle = native.createObserver(() => calls.push(names(native.takeRecords(handle, false))));
  native.observe(handle, {type: 1, buffered: true});
  assert.deepEqual(names(native.takeRecords(handle, false)), ['m1', 'm2']);
  flush();
  assert.deepEqual(calls, [[]]);
  native.observe(handle, {type: 3, buffered: true});
  native.reportMeasure('x2', 4, 1);
  assert.equal(tasks.length, 0);
  native.observe(handle, {type: 2});
  native.reportMeasure('y', 5, 1);
  assert.equal(tasks.length, 1);
  native.observe(handle, {entryTypes: [2]});
  native.reportMark('m3', 6);
  native.reportMeasure('y2', 7, 1);
  assert.equal(tasks.length, 1);
  flush();
  assert.deepEqual(calls.at(-1), ['y', 'y2']);
});

test('disconnect stops delivery but keeps pending records and subscriptions, and observing again resumes', () => {
  const {native, tasks, flush} = host();
  const calls = [];
  const handle = native.createObserver(() => calls.push(names(native.takeRecords(handle, true))));
  native.observe(handle, {type: 1});
  native.reportMark('a', 1);
  native.disconnect(handle);
  native.disconnect(handle);
  native.reportMark('b', 2);
  assert.equal(tasks.length, 1);
  flush();
  assert.deepEqual(calls, [['a']]);
  native.observe(handle, {type: 2});
  native.reportMark('c', 3);
  native.reportMeasure('d', 4, 1);
  flush();
  assert.deepEqual(calls.at(-1), ['c', 'd']);
});

test('foreign observer handles are ignored and callbacks must be functions', () => {
  const {native, tasks} = host();
  assert.throws(() => native.createObserver(), TypeError);
  assert.throws(() => native.createObserver({}), TypeError);
  const foreign = {};
  native.observe(foreign, {type: 1});
  native.disconnect(foreign);
  assert.deepEqual(native.takeRecords(foreign, true), []);
  assert.equal(native.getDroppedEntriesCount(foreign), 0);
  native.reportMark('a', 1);
  assert.equal(tasks.length, 0);
  assert.equal(native.getDroppedEntriesCount(native.createObserver(() => {})), 0);
});

test('memory maps to the Hermes names RN reads, re-reads the host on every call and reports nothing without a host', () => {
  let info = {usedJSHeapSize: 3, totalJSHeapSize: 5, jsHeapSizeLimit: '11'};
  const {native} = host(() => info);
  assert.deepEqual(native.getSimpleMemoryInfo(), {usedJSHeapSize: 3, totalJSHeapSize: 5, hermes_heapSize: 5, hermes_allocatedBytes: 3});
  info = {usedJSHeapSize: 4, totalJSHeapSize: 6, jsHeapSizeLimit: 11};
  assert.deepEqual(native.getSimpleMemoryInfo(), {usedJSHeapSize: 4, totalJSHeapSize: 6, jsHeapSizeLimit: 11, hermes_heapSize: 6, hermes_allocatedBytes: 4});
  info = null;
  assert.deepEqual(native.getSimpleMemoryInfo(), {});
  assert.deepEqual(host().native.getSimpleMemoryInfo(), {});
  assert.deepEqual(host(() => ({hermes_heapSize: 1})).native.getSimpleMemoryInfo(), {});
});

test('the timeline supports mark and measure only, with no event counts', () => {
  const {native} = host();
  assert.deepEqual(native.getSupportedPerformanceEntryTypes(), [1, 2]);
  assert.deepEqual(native.getEventCounts(), []);
  native.reportMark('a', 1);
  native.clearEventCountsForTesting();
  assert.deepEqual(native.getEventCounts(), []);
});

test('createPerformance injects through Function.toString into a bare engine global and works when destructured', () => {
  const source = createPerformance.toString();
  assert.doesNotMatch(source, /\b(import|require|process|Buffer|globalThis|window|document|console|performance|queueMicrotask|setTimeout|structuredClone)\b/);
  const tasks = [];
  const context = createContext({clock: 7.5, tasks, Date: {now: () => 5000}, memory: () => ({usedJSHeapSize: 3, totalJSHeapSize: 5})});
  for (const name of ['performance', 'queueMicrotask', 'process', 'require', 'setTimeout']) assert.equal(runInContext(`typeof ${name}`, context), 'undefined');
  const api = runInContext(`(${source})(() => clock, task => tasks.push(task), memory)`, context);
  const {now, timeOrigin, reportMark, getEntries, getMarkTime, getSimpleMemoryInfo, getReactNativeStartupTiming, getSupportedPerformanceEntryTypes, createObserver, observe, takeRecords} = api;
  assert.equal(now(), 7.5);
  context.clock = 9;
  assert.equal(now(), 9);
  assert.equal(timeOrigin(), 4991);
  context.clock = 100;
  assert.equal(timeOrigin(), 4991);
  assert.deepEqual(Object.entries(getReactNativeStartupTiming()).sort(), [['initializeRuntimeStart', 7.5], ['startTime', 7.5]]);
  assert.deepEqual(Object.entries(getSimpleMemoryInfo()).sort(), [['hermes_allocatedBytes', 3], ['hermes_heapSize', 5], ['totalJSHeapSize', 5], ['usedJSHeapSize', 3]]);
  assert.deepEqual(Array.from(getSupportedPerformanceEntryTypes()), [1, 2]);
  reportMark('a', 1);
  assert.equal(getMarkTime('a'), 1);
  assert.equal(JSON.stringify(getEntries()), '[{"name":"a","entryType":1,"startTime":1,"duration":0}]');
  const batches = [];
  const handle = createObserver(() => batches.push(JSON.stringify(takeRecords(handle, true))));
  observe(handle, {type: 1, buffered: true});
  reportMark('b', 2);
  assert.deepEqual(batches, []);
  assert.equal(tasks.length, 1);
  tasks.shift()();
  assert.deepEqual(batches, ['[{"name":"a","entryType":1,"startTime":1,"duration":0},{"name":"b","entryType":1,"startTime":2,"duration":0}]']);
});

const audit = fileURLToPath(new URL('../.build/rn-audit/node_modules/', import.meta.url));
const rnRoot = join(audit, 'react-native/');
const webapis = join(rnRoot, 'src/private/webapis/performance/');

function reactNative(native) {
  const require = createRequire(audit);
  const babel = require('@babel/core');
  const preset = require.resolve('@react-native/babel-preset');
  const modules = new Map();
  function load(spec, from) {
    const file = spec.startsWith('.') ? resolve(dirname(from), spec) : spec;
    if (file === join(webapis, 'specs/NativePerformance')) return {__esModule: true, default: native};
    if (!file.startsWith(rnRoot)) return require(file);
    const path = file + '.js';
    if (!modules.has(path)) {
      const module = {exports: {}};
      modules.set(path, module);
      const {code} = babel.transformSync(readFileSync(path, 'utf8'), {filename: path, babelrc: false, configFile: false, presets: [preset]});
      new Function('require', 'module', 'exports', code)(name => load(name, path), module, module.exports);
    }
    return modules.get(path).exports;
  }
  const base = join(webapis, 'index.js');
  return {Performance: load('./Performance', base).default, PerformanceObserver: load('./PerformanceObserver', base).PerformanceObserver};
}

test('React Native 0.89.1 runs its own Performance and PerformanceObserver polyfills on the module', {skip: !existsSync(webapis) && 'React Native sources are not installed in .build/rn-audit'}, () => {
  const state = host(() => ({usedJSHeapSize: 3, totalJSHeapSize: 5}));
  const {native, flush} = state;
  const {Performance, PerformanceObserver} = reactNative(native);
  const performance = new Performance();
  assert.deepEqual([...PerformanceObserver.supportedEntryTypes], ['mark', 'measure']);
  assert.equal(performance.mark('boot', {startTime: 10, detail: {phase: 1}}).detail.phase, 1);
  performance.mark('boot', {startTime: 20});
  performance.measure('startup', 'boot');
  state.clock = 35;
  performance.measure('ready');
  assert.throws(() => performance.measure('x', 'missing'), {name: 'SyntaxError', message: "Failed to execute 'measure' on 'Performance': The mark 'missing' does not exist."});
  assert.deepEqual(performance.getEntries().map(entry => [entry.name, entry.entryType, entry.startTime, entry.duration, entry.detail]), [
    ['ready', 'measure', 0, 35, null],
    ['boot', 'mark', 10, 0, null],
    ['startup', 'measure', 20, -20, null],
    ['boot', 'mark', 20, 0, null],
  ]);
  assert.deepEqual(performance.getEntriesByName('boot', 'mark').map(entry => entry.startTime), [10, 20]);
  assert.deepEqual(performance.getEntriesByType('measure').map(entry => entry.name), ['ready', 'startup']);
  assert.deepEqual(performance.mark('json').toJSON(), {name: 'json', entryType: 'mark', startTime: 35, duration: 0});
  assert.equal(performance.now(), 35);
  assert.equal(performance.timeOrigin, native.timeOrigin());
  const timing = performance.rnStartupTiming;
  assert.deepEqual([timing.startTime, timing.initializeRuntimeStart, timing.executeJavaScriptBundleEntryPointStart, timing.endTime], [0, 0, undefined, undefined]);
  assert.deepEqual([performance.memory.usedJSHeapSize, performance.memory.totalJSHeapSize, performance.memory.jsHeapSizeLimit], [3, 5, null]);
  assert.equal(performance.eventCounts.size, 0);
  const batches = [];
  const observer = new PerformanceObserver((list, source, options) => {
    assert.equal(source, observer);
    batches.push([list.getEntries().map(entry => `${entry.entryType}:${entry.name}`), list.getEntriesByName('boot').length, options.droppedEntriesCount]);
  });
  observer.observe({type: 'mark', buffered: true});
  assert.deepEqual(observer.takeRecords().map(entry => entry.name), ['boot', 'boot', 'json']);
  flush();
  assert.deepEqual(batches, []);
  performance.mark('frame');
  performance.measure('paint', {start: 'frame'});
  performance.mark('boot', {startTime: 36});
  flush();
  assert.deepEqual(batches, [[['mark:frame', 'mark:boot'], 1, 0]]);
  const multi = new PerformanceObserver(list => batches.push(list.getEntriesByType('measure').map(entry => entry.name)));
  multi.observe({entryTypes: ['mark', 'measure']});
  performance.mark('a');
  performance.measure('b', {start: 1, duration: 2});
  performance.mark('c');
  flush();
  assert.deepEqual(batches.at(-1), ['b']);
  multi.disconnect();
  performance.mark('dropped');
  flush();
  assert.deepEqual(multi.takeRecords(), []);
  observer.disconnect();
  assert.throws(() => new PerformanceObserver(), TypeError);
  assert.throws(() => observer.observe({type: 'event', entryTypes: ['mark']}), TypeError);
  performance.clearMarks('boot');
  performance.clearMeasures();
  assert.deepEqual(performance.getEntries().map(entry => entry.name), ['json', 'frame', 'a', 'c', 'dropped']);
});
