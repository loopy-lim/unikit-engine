import React, {useState} from 'react';
import {AppRegistry, Pressable, Text, TurboModuleRegistry, View} from 'react-native';
import storage from '@react-native-async-storage/async-storage';

const native = TurboModuleRegistry.getEnforcing('RNCAsyncStorage');
const pairs = [['plain', 'original'], ['plain\0tail', 'a\0b'], ['', '\0'], ['é', '🎉'], ['e\u0301', '한글'], ['\ufeffkey', '\ufeff한\0🎉']];
const check = ok => { if (!ok) throw new Error('Storage assertion failed'); };

async function rejected(run, batch = false, locked = false) {
  let count = 0, first;
  const error = await run((err, value) => {
    count++;
    first = err;
    check(value == null);
  }).then(() => null, err => err);
  check(count === 1 && first === error && Array.isArray(error) === batch);
  const single = batch ? error[0] : error;
  check(single instanceof Error && single.message.length > 0);
  if (locked) check(single.message === 'database is locked');
}

async function snapshot(expected) {
  let calls = 0, seen;
  const keys = await storage.getAllKeys((error, value) => {
    calls++;
    check(error === null);
    seen = value;
  });
  check(calls === 1 && keys === seen && keys.length === expected.length);
  for (const [key, value] of expected) {
    check(keys.includes(key) && await storage.getItem(key) === value);
  }
}

async function seed() {
  await snapshot([]);
  await storage.multiSet(pairs);
  await snapshot(pairs);
  const bad = 'plain\ud800x';
  await rejected(cb => storage.setItem(bad, 'wrong', cb));
  await rejected(cb => storage.getItem(bad, cb));
  await rejected(cb => storage.removeItem(bad, cb));
  await rejected(cb => storage.multiSet([['plain', 'wrong'], ['bad', '\udc00']], cb), true);
  await rejected(cb => storage.multiRemove(['plain', bad], cb), true);
  const trap = ['plain', 'other'];
  Object.defineProperty(trap, 1, {get() { throw new Error('storageGetterMarker7'); }});
  for (const [method, args] of [['multiRemove', trap], ['multiSet', [['plain', 42]]], ['multiGet', [42]]]) {
    const calls = [];
    native[method](args, (...result) => calls.push(result));
    check(calls.length === 1 && calls[0].length === 1);
    const [error] = calls[0][0];
    check(['Invalid storage arguments', 'Expected a storage string'].includes(error.message));
  }
  await snapshot(pairs);
}

async function rollback() {
  await rejected(cb => storage.multiRemove(['plain', 'é'], cb), true);
  await rejected(cb => storage.clear(cb));
}

async function locked() {
  await rejected(cb => storage.removeItem('plain', cb), false, true);
  await rejected(cb => storage.multiRemove(['é'], cb), true, true);
  await rejected(cb => storage.clear(cb), false, true);
  await rejected(cb => storage.getAllKeys(cb), false, true);
  const calls = [];
  native.getAllKeys((...args) => calls.push(args));
  check(calls.length === 1 && calls[0].length === 1 && calls[0][0].message === 'database is locked');
}

async function recover() {
  await snapshot(pairs);
  await storage.multiRemove([]);
  let calls = 0, nested;
  await storage.removeItem('plain\0tail', error => {
    check(error === undefined);
    calls++;
    nested = storage.multiRemove(['missing', 'é', 'é'], err => {
      check(err === null);
      calls++;
    });
  });
  await nested;
  check(calls === 2);
  await snapshot([pairs[0], pairs[2], pairs[4], pairs[5]]);
  const sentinel = new Error('callback');
  const result = await storage.clear(err => {
    calls++;
    check(err === null);
    throw sentinel;
  }).then(() => null, err => err);
  check(result === sentinel && calls === 3);
  await snapshot([]);
  await storage.clear();
  await storage.setItem('final\0key', '한\0🎉');
  await snapshot([['final\0key', '한\0🎉']]);
}

const steps = {seed, trigger: rollback, commit: rollback, locked, recover};
function App() {
  const [status, set] = useState('ready');
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{fontSize: 24}}>Storage {status}</Text>
    {Object.entries(steps).map(([name, run], i) =>
      <Pressable key={name} onPress={() => run().then(() => set(name + ' ok'), () => set(name + ' failed'))}
        style={{position: 'absolute', top: 80 + 80 * i, width: 240, height: 60, backgroundColor: '#254486', alignItems: 'center', justifyContent: 'center'}}>
        <Text style={{color: 'white', fontSize: 20}}>{name}</Text>
      </Pressable>)}
  </View>;
}
AppRegistry.registerComponent('StorageTest', () => App);
