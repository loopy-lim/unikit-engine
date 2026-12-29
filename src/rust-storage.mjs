import {closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';

function text(value) {
  if (typeof value !== 'string' || !value.isWellFormed() || value.includes('\0')) throw new Error('Invalid storage string');
  return value;
}

function merge(left, right, depth = 0) {
  if (depth > 64) throw new Error('Storage merge too deep');
  const object = v => v && typeof v === 'object' && !Array.isArray(v);
  if (!object(left) || !object(right)) return right;
  const result = Object.assign(Object.create(null), left);
  for (const key of Object.keys(right)) result[key] = merge(result[key], right[key], depth + 1);
  return result;
}

function privateDatabase(directory) {
  const uid = process.getuid?.();
  const invalid = () => { throw new Error('Invalid storage path'); };
  let root = resolve(directory);
  if (process.platform === 'darwin') root = root.replace(/^\/(var|tmp)\//, '/private/$1/');
  const paths = [];
  for (let path = root; dirname(path) !== path; path = dirname(path)) paths.push(path);
  if (!paths.length) invalid();
  for (const path of paths.reverse()) {
    try { mkdirSync(path, {mode: 0o700}); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    const info = lstatSync(path);
    if (!info.isDirectory()) invalid();
    if (uid === undefined) continue;
    if (path === root) {
      if (info.uid !== uid || (info.mode & 0o077)) invalid();
    } else if ((info.uid !== uid && info.uid !== 0) || ((info.mode & 0o022) && !(info.mode & 0o1000))) invalid();
  }
  const path = join(root, 'storage.sqlite');
  const validate = info => {
    if (!info.isFile() || info.nlink !== 1 || (uid !== undefined && info.uid !== uid)) invalid();
  };
  const existing = lstatSync(path, {throwIfNoEntry: false});
  if (existing) validate(existing);
  const fd = openSync(path, constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    const info = fstatSync(fd);
    validate(info);
    if (uid !== undefined && (info.mode & 0o077)) fchmodSync(fd, 0o600);
  } finally { closeSync(fd); }
  return path;
}

export function openStorage(directory) {
  const {DatabaseSync} = process.getBuiltinModule('node:sqlite');
  const path = privateDatabase(directory);
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=100; PRAGMA trusted_schema=OFF; CREATE TABLE IF NOT EXISTS entries(key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.exec('CREATE TABLE IF NOT EXISTS preferences(scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(scope,key))');
  const get = db.prepare('SELECT value FROM entries WHERE key=?');
  const put = db.prepare('INSERT OR REPLACE INTO entries(key,value) VALUES (?,?)');
  const remove = db.prepare('DELETE FROM entries WHERE key=?');
  const keys = db.prepare('SELECT key FROM entries');
  const read = key => get.get(text(key))?.value ?? null;
  function transaction(batch, callback, run) {
    let result;
    try {
      db.exec('BEGIN');
      try {
        result = run();
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    } catch {
      const error = {message: 'Storage operation failed'};
      return callback(batch ? [error] : error);
    }
    if (result === undefined) callback(null);
    else callback(null, result);
  }
  function set(pairs, callback, merging) {
    transaction(true, callback, () => {
      for (const pair of pairs) {
        if (!Array.isArray(pair) || pair.length !== 2) throw new Error('Expected key/value pair');
        const [key, value] = pair.map(text);
        const old = merging && read(key);
        put.run(key, old ? JSON.stringify(merge(JSON.parse(old), JSON.parse(value))) : value);
      }
    });
  }
  const preferences = scope => {
    const put = db.prepare('INSERT OR REPLACE INTO preferences(scope,key,value) VALUES (?,?,?)');
    const del = db.prepare('DELETE FROM preferences WHERE scope=? AND key=?');
    function update(entries, operation) {
      transaction(false, error => { if (error) throw new Error(error.message); }, () => {
        for (const [key, value] of entries) operation(scope, text(key), value);
      });
    }
    return {
      read() {
        const result = Object.create(null);
        for (const {key, value} of db.prepare('SELECT key,value FROM preferences WHERE scope=?').all(scope)) result[key] = JSON.parse(value);
        return result;
      },
      setValues: values => update(Object.entries(values), (s, k, v) => {
        const json = JSON.stringify(v);
        if (json !== undefined) put.run(s, k, json);
      }),
      deleteValues: keys => update(keys.map(key => [key]), (s, k) => del.run(s, k)),
    };
  };
  const settings = preferences('settings');
  const language = preferences('i18n');
  return {
    settings: {
      getConstants: () => ({settings: settings.read()}),
      setValues: settings.setValues,
      deleteValues: settings.deleteValues,
    },
    i18n: {
      getConstants() {
        const locale = new Intl.Locale(Intl.DateTimeFormat().resolvedOptions().locale);
        const {force = false, allow = true, swap = true} = language.read();
        return {isRTL: force || (allow && (locale.getTextInfo?.() ?? locale.textInfo)?.direction === 'rtl'), doLeftAndRightSwapInRTL: swap,
          localeIdentifier: locale.toString().replaceAll('-', '_')};
      },
      forceRTL: value => language.setValues({force: !!value}),
      allowRTL: value => language.setValues({allow: !!value}),
      swapLeftAndRightInRTL: value => language.setValues({swap: !!value}),
    },
    module: {
      multiGet: (list, callback) => transaction(true, callback, () => list.map(key => [key, read(key)])),
      multiSet: (pairs, callback) => set(pairs, callback, false),
      multiMerge: (pairs, callback) => set(pairs, callback, true),
      multiRemove: (list, callback) => transaction(true, callback, () => { for (const key of list) remove.run(text(key)); }),
      clear: callback => transaction(false, callback, () => db.exec('DELETE FROM entries')),
      getAllKeys: callback => transaction(false, callback, () => keys.all().map(row => row.key)),
    },
    close: () => db.close(),
  };
}
