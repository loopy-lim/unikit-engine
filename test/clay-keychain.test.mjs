import assert from 'node:assert/strict';
import {test} from 'node:test';
import adapter from '../examples/rustra-keychain/adapter.js';

test('Keychain rejects unsupported policies before passing credentials to Rust', async () => {
  let calls = 0;
  const manager = adapter(() => { calls++; });
  for (const options of [
    {accessControl: 'BiometryAny'}, {securityLevel: 'SECURE_HARDWARE'}, {accessGroup: 'shared'},
    {storage: 'AES_GCM'}, {accessible: 'WhenUnlocked'}, {synchronizable: true},
    {authenticationType: 'TouchID'}, {authenticationPrompt: {title: 'Authorize'}},
    {service: ''}, {service: 1}, {unknown: true},
  ]) {
    await assert.rejects(manager.setGenericPasswordForOptions(options, 'user', 'synthetic'), /Unsupported|Invalid/);
    await assert.rejects(manager.getGenericPasswordForOptions(options), /Unsupported|Invalid/);
    await assert.rejects(manager.hasGenericPasswordForOptions(options), /Unsupported|Invalid/);
    await assert.rejects(manager.resetGenericPasswordForOptions(options), /Unsupported|Invalid/);
  }
  await assert.rejects(manager.setGenericPasswordForOptions({}, 'user', ''), /credentials/);
  await assert.rejects(manager.getAllGenericPasswordServices(), /Unsupported/);
  await assert.rejects(manager.setInternetCredentialsForServer('example.org', 'user', 'synthetic'), /Unsupported/);
  assert.equal(calls, 0);
});

test('Keychain propagates storage failures rather than reporting missing items or success', async () => {
  const manager = adapter(() => { throw new Error('locked'); });
  await assert.rejects(manager.setGenericPasswordForOptions({}, 'user', 'synthetic'), /locked/);
  await assert.rejects(manager.getGenericPasswordForOptions(), /locked/);
  await assert.rejects(manager.hasGenericPasswordForOptions(), /locked/);
  await assert.rejects(manager.resetGenericPasswordForOptions(), /locked/);
  const failed = adapter(() => ({found: false}));
  await assert.rejects(failed.setGenericPasswordForOptions({}, 'user', 'synthetic'), /write failed/);
});
