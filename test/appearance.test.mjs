import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const init = readFileSync(new URL('../runtime/portable/init.js', import.meta.url), 'utf8');

test('system appearance follows AppKit except while the RN app overrides it', () => {
  const api = {nativeModuleProxy: {}, nativePerformanceNow: () => 0, __unikitDark: true, __unikitOSVersion: '26.1.0'};
  runInNewContext(init, api);
  const {Appearance, PlatformConstants} = api.nativeModuleProxy;
  assert.equal(PlatformConstants.getConstants().osVersion, '26.1.0');
  assert.equal(Appearance.getColorScheme(), 'dark');
  const changes = [];
  api.RN$registerCallableModule('RCTDeviceEventEmitter', () => ({emit(name, event) {
    assert.equal(name, 'appearanceChanged');
    changes.push(event.colorScheme);
  }}));
  api.__appearance(false);
  api.__appearance(false);
  Appearance.setColorScheme('dark');
  api.__appearance(true);
  api.__appearance(false);
  assert.equal(Appearance.getColorScheme(), 'dark');
  Appearance.setColorScheme('auto');
  assert.equal(Appearance.getColorScheme(), 'light');
  assert.deepEqual(changes, ['light', 'dark', 'light']);
});
