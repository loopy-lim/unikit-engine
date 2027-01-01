import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import {parseSafeArea, resolveViewport, viewportCmdExports, viewportEnv, viewportShellExports} from '../src/viewport.mjs';

const init = readFileSync(new URL('../runtime/portable/init.js', import.meta.url), 'utf8');
const cli = fileURLToPath(new URL('../bin/unikit-engine.mjs', import.meta.url));

test('resolveViewport handles phone presets, fixed/resizable overrides, profiles and safe-area', () => {
  assert.equal(resolveViewport({}), null);

  const phone = resolveViewport({viewport: 'phone'});
  assert.deepEqual(phone, {width: 390, height: 844, fixed: true, persona: null, idiom: 'phone', safeArea: null});

  const unlockedPhone = resolveViewport({viewport: 'phone', resizable: true});
  assert.equal(unlockedPhone.fixed, false);
  assert.equal(unlockedPhone.width, 390);
  assert.equal(unlockedPhone.height, 844);

  const lockedDesktop = resolveViewport({viewport: 'desktop', fixed: true});
  assert.equal(lockedDesktop.fixed, true);
  assert.equal(lockedDesktop.width, 800);
  assert.equal(lockedDesktop.height, 600);

  const custom = resolveViewport({viewport: '412x915', fixed: true, profile: 'ios', 'safe-area': 'iphone'});
  assert.deepEqual(custom, {
    width: 412,
    height: 915,
    fixed: true,
    persona: 'ios',
    idiom: 'phone',
    safeArea: {top: 47, right: 0, bottom: 34, left: 0},
  });

  const iosPhone = resolveViewport({profile: 'ios-phone'});
  assert.deepEqual(iosPhone, {width: 390, height: 844, fixed: true, persona: 'ios', idiom: 'phone', safeArea: null});

  const env = viewportEnv(custom);
  assert.deepEqual(env, {
    UNIKIT_WINDOW_WIDTH: '412',
    UNIKIT_WINDOW_HEIGHT: '915',
    UNIKIT_WINDOW_FIXED: '1',
    UNIKIT_IOS_PROFILE: 'ios',
    UNIKIT_INTERFACE_IDIOM: 'phone',
    UNIKIT_SAFE_AREA_INSETS: '47,0,34,0',
  });
  assert.match(viewportShellExports(custom), /export UNIKIT_WINDOW_FIXED="\$\{UNIKIT_WINDOW_FIXED:-1\}"/);
  assert.match(viewportCmdExports(custom), /if not defined UNIKIT_WINDOW_FIXED set "UNIKIT_WINDOW_FIXED=1"/);

  assert.throws(() => resolveViewport({fixed: true, resizable: true}), /Cannot combine/);
  assert.throws(() => resolveViewport({viewport: '99x99'}), /Invalid --viewport/);
  assert.throws(() => resolveViewport({profile: 'android'}), /Invalid --profile/);
  assert.throws(() => parseSafeArea('1,2,3'), /Invalid --safe-area/);
  assert.throws(() => parseSafeArea('300,0,0,0'), /Invalid --safe-area/);
});

test('init.js iOS persona keeps host bridges working while reporting consistent iOS constants and SafeArea', async () => {
  const invoked = [];
  const api = {
    nativeModuleProxy: {},
    nativePerformanceNow: () => 0,
    __unikitOSVersion: '6.12.0',
    __unikitSystemName: 'Linux',
    __unikitProfile: 'ios',
    __unikitInterfaceIdiom: 'phone',
    __unikitSafeAreaInsets: {top: 47, right: 0, bottom: 34, left: 0},
    __unikitNative: {
      invokeTyped(name, args) {
        invoked.push([name, {...args}]);
        if (name === 'clipboardRead') return {text: 'hello'};
        if (name === 'linkingCanOpenUrl') return {ok: true};
        return {};
      },
    },
  };
  runInNewContext(init, api);
  api.__windowSize(390, 844, 2);
  api.__unikitLink(['RNCSafeAreaContext'], false);

  const platform = api.nativeModuleProxy.PlatformConstants.getConstants();
  assert.equal(platform.systemName, 'iOS');
  assert.equal(platform.osVersion, '18.0');
  assert.equal(platform.interfaceIdiom, 'phone');

  assert.equal(api.nativeModuleProxy.StatusBarManager.getConstants().HEIGHT, 47);
  const statusBarHeight = await new Promise(resolve => api.nativeModuleProxy.StatusBarManager.getHeight(resolve));
  assert.equal(statusBarHeight.height, 47);

  const metrics = api.nativeModuleProxy.RNCSafeAreaContext.getConstants().initialWindowMetrics;
  assert.deepEqual({...metrics.insets}, {top: 47, right: 0, bottom: 34, left: 0});
  assert.deepEqual({...metrics.frame}, {x: 0, y: 0, width: 390, height: 844});

  assert.equal(await api.nativeModuleProxy.Clipboard.getString(), 'hello');
  assert.equal(await api.nativeModuleProxy.LinkingManager.canOpenURL('https://example.com'), true);
  assert.deepEqual(invoked, [
    ['clipboardRead', {}],
    ['linkingCanOpenUrl', {url: 'https://example.com'}],
  ]);
});

test('init.js wires macOS LinkingManager host functions cleanly', async () => {
  const opened = [];
  const api = {
    nativeModuleProxy: {},
    nativePerformanceNow: () => 0,
    __unikitOSVersion: '26.1.0',
    __unikitSystemName: 'macOS',
    __unikitCanOpenURL: url => url.startsWith('https://'),
    __unikitOpenURL: url => {
      if (!url.startsWith('https://')) return false;
      opened.push(url);
      return true;
    },
    __unikitOpenSettings: () => {
      opened.push('settings');
      return true;
    },
  };
  runInNewContext(init, api);
  const {LinkingManager} = api.nativeModuleProxy;
  assert.equal(await LinkingManager.canOpenURL('https://unikit.ll3.kr'), true);
  assert.equal(await LinkingManager.canOpenURL('file:///etc/passwd'), false);
  await LinkingManager.openURL('https://unikit.ll3.kr');
  await LinkingManager.openSettings();
  await assert.rejects(() => LinkingManager.openURL('file:///etc/passwd'), /Unable to open URL/);
  assert.deepEqual(opened, ['https://unikit.ll3.kr', 'settings']);
});

test('CLI validates viewport/profile options and exposes them in help', () => {
  const help = spawnSync(cli, ['--help'], {encoding: 'utf8'});
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--viewport phone/);
  assert.match(help.stdout, /--fixed\|--resizable/);
  assert.match(help.stdout, /--profile desktop\|ios\|ios-phone\|ios-pad/);

  for (const args of [
    ['doctor', '.', '--fixed', '--resizable'],
    ['doctor', '.', '--viewport', 'bad'],
    ['doctor', '.', '--profile', 'unknown'],
    ['doctor', '.', '--safe-area', 'bad'],
  ]) {
    const result = spawnSync(cli, args, {encoding: 'utf8'});
    assert.equal(result.status, 1);
  }
});
