import assert from 'node:assert/strict';
import {test} from 'node:test';
import {chmodSync, linkSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openStorage} from '../src/rust-storage.mjs';
import {createSurface} from '../src/rust.mjs';

function temporary(t) {
  const root = mkdtempSync(join(tmpdir(), 'unikit-store-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  return root;
}

test('RNCAsyncStorage survives remount and keeps app directories separate', t => {
  const root = temporary(t);
  const run = (app, code) => {
    const surface = createSurface(app, `RN$AppRegistry = {runApplication() {
      const db = nativeModuleProxy.RNCAsyncStorage;
      const check = error => { if (error) throw new Error(JSON.stringify(error)); };
      ${code}
    }};`, assert.fail, undefined, {data: join(root, app)});
    try {surface.receive({type: 'size', width: 100, height: 100, scale: 1});} finally {surface.close();}
  };
  run('one', `db.multiSet([['한글', '🚆']], check);
    nativeModuleProxy.SettingsManager.setValues({user: {language: 'ko'}, ignored: undefined, deleted: 1});
    nativeModuleProxy.SettingsManager.deleteValues(['deleted']);
    nativeModuleProxy.I18nManager.forceRTL(true);
  `);
  run('one', `db.multiGet(['한글','missing'], (error, values) => {
    check(error); if (values[0][1] !== '🚆' || values[1][1] !== null) throw new Error('Missing stored value');
  });`);
  run('one', `db.clear(check);
    const {settings} = nativeModuleProxy.SettingsManager.getConstants();
    if (settings.user.language !== 'ko' || 'deleted' in settings || 'ignored' in settings) throw new Error('Settings persistence');
    if (!nativeModuleProxy.I18nManager.getConstants().isRTL) throw new Error('Language persistence');
  `);
  run('two', `db.getAllKeys((error, keys) => { check(error); if (keys.length) throw new Error('App data leaked'); });`);
});

test('storage protects existing and new databases and refuses indirect links', {skip: process.platform === 'win32'}, t => {
  const root = temporary(t);
  const dir = join(root, 'app');
  const file = join(dir, 'storage.sqlite');
  openStorage(dir).close();
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  chmodSync(file, 0o644);
  openStorage(dir).close();
  assert.equal(statSync(file).mode & 0o777, 0o600);
  symlinkSync(dir, join(root, 'alias'));
  assert.throws(() => openStorage(join(root, 'alias', 'child')), /Invalid storage path/);
  linkSync(file, join(root, 'linked'));
  assert.throws(() => openStorage(dir), /Invalid storage path/);
  const shared = join(root, 'shared');
  mkdirSync(shared);
  chmodSync(shared, 0o755);
  assert.throws(() => openStorage(shared), /Invalid storage path/);
  chmodSync(shared, 0o777);
  assert.throws(() => openStorage(join(shared, 'child')), /Invalid storage path/);
});

test('storage rolls back invalid batches, merges JSON, removes entries and refuses symlinks', t => {
  const root = temporary(t);
  const store = openStorage(root);
  try {
    const db = store.module;
    const ok = err => assert.equal(err, null);
    db.multiSet([['a', '{"data":{"b":2}}']], ok);
    db.multiMerge([['a', '{"data":{"c":3}}']], ok);
    db.multiSet([['a', 'bad'], ['b', false]], err => assert.ok(err[0].message));
    db.multiGet(['a'], (err, pairs) => {ok(err); assert.deepEqual(JSON.parse(pairs[0][1]), {data:{b:2,c:3}});});
    db.multiRemove(['a'], ok);
    db.getAllKeys((err, keys) => {ok(err); assert.deepEqual(keys, []);});
    db.clear(ok);
    if (process.platform !== 'win32') {
      symlinkSync(root, join(root,'link'));
      assert.throws(() => openStorage(join(root, 'link')), /Invalid storage path/);
    }
  } finally {
    store.close();
  }
});
