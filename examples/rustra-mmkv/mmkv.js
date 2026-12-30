const {useCallback, useEffect, useMemo, useRef, useSyncExternalStore} = require('react');
const {UniKitMMKV} = require('react-native').NativeModules;
const listeners = new Map();
const instances = new WeakSet();
const defaultId = 'mmkv.default';
let shared;

function checkId(id) {
  if (typeof id !== 'string' || !id) throw new TypeError('MMKV requires a non-empty id');
  return id;
}

function existsMMKV(id) {
  return UniKitMMKV.storage('exists', checkId(id)).found;
}

function deleteMMKV(id) {
  const deleted = UniKitMMKV.storage('delete', checkId(id)).found;
  if (deleted && id === defaultId) shared = undefined;
  return deleted;
}

function unsupported() {
  throw new Error('MMKV encryption is not supported by the SQLite plugin');
}

function encode(value) {
  if (value instanceof ArrayBuffer) {
    const bytes = new Uint8Array(value);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
    return ['buffer', hex];
  }
  const kind = typeof value;
  if (!['string', 'boolean', 'number'].includes(kind)) throw new TypeError('Unsupported MMKV value');
  return [kind, Object.is(value, -0) ? '-0' : String(value)];
}

function decodeBuffer(hex) {
  if (hex === undefined) return undefined;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes.buffer;
}

function configuration(config) {
  const {id = defaultId, mode = 'single-process', readOnly = false, compareBeforeSet = false} = config ?? {};
  checkId(id);
  for (const option of ['path', 'encryptionKey', 'encryptionType', 'recoveryStrategy']) {
    if (config?.[option] !== undefined) throw new Error(`Unsupported MMKV option: ${option}`);
  }
  if (mode !== 'single-process') throw new Error('Unsupported MMKV mode');
  if (typeof readOnly !== 'boolean' || typeof compareBeforeSet !== 'boolean') throw new TypeError('Invalid MMKV flags');
  return {id, readOnly, compareBeforeSet};
}

function createMMKV(config) {
  const {id, readOnly, compareBeforeSet} = configuration(config);
  function call(operation, key = '', ...args) {
    if (typeof key !== 'string') throw new TypeError('Expected an MMKV string key');
    return UniKitMMKV.storage(operation, id, key, ...args);
  }
  if (!readOnly) call('open');
  else if (!existsMMKV(id)) throw new Error('Missing read-only MMKV store');

  function write(...args) {
    if (readOnly) throw new Error('Read-only MMKV store');
    return call(...args);
  }
  function read(key, type, convert) {
    const {kind, data} = call('get', key);
    return kind === type ? convert(data) : undefined;
  }
  function notify(key) {
    for (const listener of Array.from(listeners.get(id) ?? [])) listener(key);
  }
  const instance = {
    id, isReadOnly: readOnly, isEncrypted: false,
    get length() { return call('stats').count; },
    get byteSize() { return call('stats').bytes; },
    get size() { return this.byteSize; },
    set(key, value) {
      if (!key) throw new Error('MMKV requires a non-empty key');
      write(compareBeforeSet ? 'compare' : 'set', key, ...encode(value));
      notify(key);
    },
    getBoolean: key => read(key, 'boolean', data => data === 'true'),
    getString: key => read(key, 'string', String),
    getNumber: key => read(key, 'number', Number),
    getBuffer: key => read(key, 'buffer', decodeBuffer),
    contains: key => call('get', key).found,
    getAllKeys: () => call('keys').keys,
    remove(key) {
      const {found} = write('remove', key);
      if (found) notify(key);
      return found;
    },
    clearAll() { write('clear').keys.forEach(notify); },
    addOnValueChangedListener(callback) {
      const callbacks = listeners.get(id) ?? new Set();
      listeners.set(id, callbacks);
      const listener = key => callback(key);
      callbacks.add(listener);
      return {remove() {
        if (callbacks.delete(listener) && !callbacks.size) listeners.delete(id);
      }};
    },
    importAllFrom(other) {
      if (!instances.has(other)) throw new TypeError('Expected an MMKV instance');
      const {keys} = write('import', other.id);
      keys.forEach(notify);
      return keys.length;
    },
    trim() { write('trim'); },
    checkContentChanged() { throw new Error('MMKV cross-process updates are unsupported'); },
    encrypt: unsupported, decrypt: unsupported, recrypt: unsupported,
  };
  instances.add(instance);
  return Object.freeze(instance);
}

function defaultStore() {
  if (!shared) shared = createMMKV();
  return shared;
}

function useMMKV(config) {
  const {id, readOnly, compareBeforeSet} = configuration(config);
  const custom = config != null;
  return useMemo(() => custom ? createMMKV({id, readOnly, compareBeforeSet}) : defaultStore(),
    [custom, id, readOnly, compareBeforeSet]);
}

function useMMKVListener(callback, store = defaultStore()) {
  const ref = useRef(callback);
  ref.current = callback;
  useEffect(() => store.addOnValueChangedListener(key => ref.current(key)).remove, [store]);
}

function useSnapshot(store, key, getter) {
  const subscribe = useCallback(update => store.addOnValueChangedListener(changed => {
    if (key === undefined || key === changed) update();
  }).remove, [store, key]);
  return useSyncExternalStore(subscribe, getter, getter);
}

function useMMKVKeys(store = defaultStore()) {
  const json = useSnapshot(store, undefined, () => JSON.stringify(store.getAllKeys()));
  return useMemo(() => JSON.parse(json), [json]);
}

function valueHook(method, serialize = value => value, deserialize = value => value) {
  return function useValue(key, store = defaultStore()) {
    const snapshot = useSnapshot(store, key, () => serialize(store[method](key)));
    const value = useMemo(() => deserialize(snapshot), [snapshot]);
    const set = useCallback(action => {
      const next = typeof action === 'function' ? action(store[method](key)) : action;
      if (next === undefined) store.remove(key);
      else store.set(key, next);
    }, [store, key]);
    return [value, set];
  };
}

const useMMKVString = valueHook('getString');
const useMMKVNumber = valueHook('getNumber');
const useMMKVBoolean = valueHook('getBoolean');
const useMMKVBuffer = valueHook('getBuffer', value => value === undefined ? undefined : encode(value)[1], decodeBuffer);

function useMMKVObject(key, store) {
  const [json, setJson] = useMMKVString(key, store);
  const value = useMemo(() => json === undefined ? undefined : JSON.parse(json), [json]);
  const set = useCallback(action => setJson(current => {
    const next = typeof action === 'function' ? action(current === undefined ? undefined : JSON.parse(current)) : action;
    return next == null ? undefined : JSON.stringify(next);
  }), [setJson]);
  return [value, set];
}

module.exports = {createMMKV, existsMMKV, deleteMMKV, useMMKV, useMMKVBoolean, useMMKVBuffer,
  useMMKVNumber, useMMKVObject, useMMKVString, useMMKVListener, useMMKVKeys};
