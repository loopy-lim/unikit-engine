import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {test} from 'node:test';

const require = createRequire(import.meta.url);
const {unikitRustra: spec} = require('../examples/rustra-mmkv/package.json');
const adapter = require(`../examples/rustra-mmkv/${spec.adapter}`);
const source = readFileSync(new URL(`../examples/rustra-mmkv/${spec.packageEntry}`, import.meta.url), 'utf8');

function fixture(invoke, react = {}) {
  const module = {};
  const native = adapter((command, args) => {
    assert.equal(command, 'mmkvStorage');
    return invoke(args);
  });
  const modules = {react, 'react-native': {NativeModules: {[spec.module]: native}}};
  new Function('module', 'require', source)(module, name => modules[name]);
  return module.exports;
}

test('MMKV 4.3.2 entry preserves the public exports and refuses unsupported modes before opening', () => {
  assert.equal(spec.target, 'react-native-mmkv');
  assert.deepEqual(spec.versions, ['4.3.2']);
  const api = fixture(() => assert.fail('unexpected storage access'));
  assert.deepEqual(Object.keys(api).sort(), ['createMMKV', 'deleteMMKV', 'existsMMKV', 'useMMKV',
    'useMMKVBoolean', 'useMMKVBuffer', 'useMMKVKeys', 'useMMKVListener', 'useMMKVNumber', 'useMMKVObject', 'useMMKVString']);
  for (const option of [{id: ''}, {path: ''}, {encryptionKey: ''}, {encryptionType: 'AES-128'},
    {mode: 'multi-process'}, {recoveryStrategy: 'recover-on-error'}, {readOnly: 'false'}]) {
    assert.throws(() => api.createMMKV(option), /MMKV/);
  }
});

test('typed MMKV adapter distinguishes missing and mismatched values, with no Node buffer dependency', () => {
  let saved = {};
  const api = fixture(args => {
    assert.equal(args.id, 'mmkv.default');
    if (args.operation === 'open') return {};
    assert.equal(args.key, 'k');
    if (args.operation === 'compare') saved = args;
    else assert.equal(args.operation, 'get');
    return saved;
  });
  const store = api.createMMKV({compareBeforeSet: true});
  assert.equal(store.getString('k'), undefined);
  for (const [method, value] of [['getString', ''], ['getString', '한\0글'], ['getBoolean', false],
    ['getNumber', 0], ['getNumber', -0], ['getNumber', Infinity], ['getNumber', NaN], ['getBuffer', new Uint8Array([0, 1, 255]).buffer]]) {
    store.set('k', value);
    assert.deepEqual(store[method]('k'), value);
    assert.equal(store[method === 'getString' ? 'getNumber' : 'getString']('k'), undefined);
  }
  assert.equal(saved.data, '0001ff');
  assert.throws(() => store.set('', true), /key/);
  assert.throws(() => store.set('k', {}), /value/);
  for (const method of ['encrypt', 'decrypt', 'recrypt', 'checkContentChanged']) assert.throws(() => store[method](), /MMKV/);
});

test('MMKV listeners observe successful changes by id, not failed writes, read-only access or missing deletes', () => {
  const api = fixture(({operation, key}) => {
    if (operation === 'set' && key === 'error') throw new Error('write failed');
    if (operation === 'clear') return {keys: ['a', 'b']};
    return {found: key !== 'missing'};
  });
  const store = api.createMMKV({id: 'x'});
  const reader = api.createMMKV({id: 'x', readOnly: true});
  const seen = [];
  const listener = reader.addOnValueChangedListener(key => seen.push(key));
  assert.throws(() => reader.set('a', 1), /Read-only/);
  assert.throws(() => reader.remove('a'), /Read-only/);
  assert.throws(() => reader.clearAll(), /Read-only/);
  assert.throws(() => store.set('error', 2), /write failed/);
  api.createMMKV().set('other', true);
  store.set('c', 1);
  assert.equal(store.remove('missing'), false);
  assert.equal(store.remove('c'), true);
  store.clearAll();
  listener.remove();
  listener.remove();
  store.set('not observed', '');
  assert.deepEqual(seen, ['c', 'c', 'a', 'b']);
});

test('MMKV object hook updates from current JSON and removes undefined values', () => {
  const cleanups = [];
  const react = {
    useMemo: fn => fn(), useCallback: fn => fn,
    useSyncExternalStore(subscribe, get) {
      cleanups.push(subscribe(() => updates++));
      return get();
    },
  };
  let updates = 0;
  let data = '{"n":1}';
  const api = fixture(args => {
    if (args.operation === 'set') data = args.data;
    if (args.operation === 'remove') data = undefined;
    return {kind: 'string', data, found: true};
  }, react);
  const store = api.createMMKV();
  const [value, set] = api.useMMKVObject('obj', store);
  assert.deepEqual(value, {n: 1});
  set(({n}) => ({n: n + 1}));
  set(({n}) => ({n: n + 1}));
  assert.equal(data, '{"n":3}');
  set(undefined);
  assert.equal(data, undefined);
  cleanups.forEach(remove => remove());
  set({n: 4});
  assert.equal(updates, 3);
});
