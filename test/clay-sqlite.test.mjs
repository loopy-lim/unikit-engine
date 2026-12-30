import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {test} from 'node:test';

const require = createRequire(import.meta.url);

function fixture(dir, target, version, command) {
  const {unikitRustra: spec} = require(`../examples/${dir}/package.json`);
  assert.equal(spec.target, target);
  assert.deepEqual(spec.versions, [version]);
  const calls = [];
  const adapter = require(`../examples/${dir}/${spec.adapter}`);
  const native = adapter((method, {name, batch}) => {
    assert.equal(method, command);
    assert.equal(name, 'visits.db');
    calls.push(JSON.parse(batch));
    if (fixtureError) throw fixtureError;
    return {json: JSON.stringify(results)};
  });
  let results = [];
  let fixtureError;
  const source = readFileSync(new URL(`../examples/${dir}/${spec.packageEntry}`, import.meta.url), 'utf8');
  const module = {};
  new Function('module', 'require', source)(module, id => {
    assert.equal(id, 'react-native');
    return {NativeModules: {[spec.module]: native}};
  });
  return {api: module.exports, calls, reply(value) { results = value; }, fail(error) { fixtureError = error; }};
}

const options = {name: 'visits.db'};
const sql = 'SELECT ? AS note, ? AS amount, ? AS error, ? AS active';
const params = ["한글'; --", 1.5, null, true];
const row = {note: params[0], amount: 1.5, error: null, active: 1};

test('SQLite storage promises wrap a result and submit each sqlBatch atomically', async () => {
  const f = fixture('rustra-sqlite', 'react-native-sqlite-storage', '6.0.1', 'linuxSqlite');
  await assert.rejects(f.api.openDatabase(options));
  f.api.enablePromise(true);
  await assert.rejects(f.api.openDatabase({...options, location: '/tmp'}));
  await assert.rejects(f.api.openDatabase({...options, readOnly: true}));
  const db = await f.api.openDatabase({...options, location: 'default'});
  assert.deepEqual(f.calls, [[]]);
  f.reply([{rows: [row], rowsAffected: 0}]);
  const [{rows, rowsAffected}] = await db.executeSql(sql, params);
  assert.equal(rowsAffected, 0);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows.item(0), row);
  assert.deepEqual(rows.raw(), [row]);
  assert.deepEqual(f.calls[1], [[sql, params]]);
  await db.sqlBatch(['DELETE FROM visits', [sql, params]]);
  assert.deepEqual(f.calls[2], [['DELETE FROM visits', []], [sql, params]]);
  for (const bad of [NaN, Infinity, undefined, {}, new Uint8Array(2), 2 ** 53]) {
    await assert.rejects(db.executeSql(sql, [bad]), /parameter/);
  }
  assert.equal(f.calls.length, 3);
  f.fail(new Error('constraint'));
  await assert.rejects(db.executeSql(sql, params), /constraint/);
  await db.close();
  await assert.rejects(db.executeSql(sql, params), /closed/);
});

test('OP SQLite opens synchronously, returns arrays and expands tuple sets into one batch', async () => {
  const f = fixture('rustra-sqlite-op', '@op-engineering/op-sqlite', '19.0.8', 'linuxOpSqlite');
  assert.throws(() => f.api.open({...options, encryptionKey: 'unused'}));
  const db = f.api.open(options);
  assert.deepEqual(f.calls, [[]]);
  f.reply([{rows: [row], rowsAffected: 0}]);
  assert.deepEqual((await db.execute(sql, params)).rows, [row]);
  assert.deepEqual(f.calls[1], [[sql, params]]);
  const insert = 'INSERT INTO visits VALUES (?)';
  f.reply([{rows: [], rowsAffected: 1}, {rows: [], rowsAffected: 1}]);
  assert.deepEqual(await db.executeBatch([[insert, [[1], [2]]]]), {rowsAffected: 2});
  assert.deepEqual(f.calls[2], [[insert, [1]], [insert, [2]]]);
  await assert.rejects(db.executeBatch([[insert, [1]], [insert, [{}]]]), /parameter/);
  assert.equal(f.calls.length, 3);
  f.fail(new Error('cannot open'));
  assert.throws(() => f.api.open(options), /cannot open/);
  db.close();
  await assert.rejects(db.execute(sql, params), /closed/);
});
