import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {copyFileSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {checkFabricApp, stageProject} from '../../src/fabric-mobile.mjs';

const serial = process.env.ANDROID_SERIAL;
assert.match(serial ?? '', /^emulator-\d+$/, 'Set ANDROID_SERIAL to a dedicated, unlocked emulator');
assert.ok(process.argv[2], 'Pass a bare RN 0.89.1 project with Hermes and AsyncStorage installed');
const work = mkdtempSync(join(tmpdir(), 'unikit-rn-test-'));
const root = join(work, 'fixture'), apk = join(work, 'Fabric.apk'), png = join(work, 'screen.png');
const id = `dev.unikit.probe${randomBytes(8).toString('hex')}`;
const adb = (...args) => execFileSync('adb', ['-s', serial, ...args], {timeout: 30000, maxBuffer: 16000000});
const shell = (...args) => adb('shell', ...args).toString().trim();
const node = (...args) => execFileSync(process.execPath, args, {stdio: 'inherit'});
function foreground() {
  assert.ok(shell('dumpsys', 'activity', 'activities').split('\n').some(line => line.includes('topResumedActivity=') && line.includes(id + '/')), 'Test activity is not in front');
}
const dp = Number(shell('wm', 'density').match(/(\d+)$/)[1]) / 160;
const px = d => String(Math.round(d * dp));
function input(...args) {
  foreground();
  shell('input', ...args);
}
async function pixel(y, expected, x = 180) {
  const deadline = Date.now() + 20000;
  let actual;
  do {
    foreground();
    writeFileSync(png, adb('exec-out', 'screencap', '-p'));
    actual = execFileSync(process.execPath, ['test/rust/android-host/pixel.mjs', png, px(x), px(y)], {encoding: 'utf8'}).trim().split('\n').at(-1);
    if (expected instanceof RegExp ? expected.test(actual) : actual === expected) return;
    await delay(150);
  } while (Date.now() < deadline);
  assert.equal(actual, expected, `Pixel at ${x},${y}dp`);
}
let installing = false;
try {
  stageProject(resolve(process.argv[2]), root, 'android');
  copyFileSync('test/clay/fabric-app.js', join(root, 'probe.js'));
  const flags = [root, '--platform', 'android', '--id', id, '--entry', 'probe.js', '--output', apk];
  node('bin/unikit-engine.mjs', 'build', ...flags);
  const {activity} = checkFabricApp('android', apk, id);
  node('test/clay/android-apk.mjs', apk);
  assert.equal(shell('pm', 'list', 'packages', id), '');
  installing = true;
  node('bin/unikit-engine.mjs', 'run', ...flags);
  await pixel(90, '#135795');
  await pixel(190, '#aaaaaa');
  await pixel(190, '#738419', 310);
  input('tap', px(180), px(90));
  await pixel(90, '#561378');
  await pixel(140, /^#b[23]8[89]9[9a]$/);
  input('tap', px(180), px(90));
  await pixel(90, '#139753');
  await pixel(140, '#671234');
  await pixel(330, '#123456');
  input('swipe', px(160), px(530), px(160), px(250), '400');
  await pixel(330, '#654321');
  await pixel(90, '#139753');
  input('tap', px(120), px(190));
  await delay(550);
  input('text', '123');
  await pixel(90, '#573195');
  const pid = shell('pidof', id);
  assert.match(pid, /^\d+$/);
  assert.match(adb('logcat', '-d', '--pid', pid).toString(), /UniKitFabric: Lynx \+ Clay frame/);
  shell('am', 'start', '-S', '-W', '-n', `${id}/${activity}`);
  await pixel(90, '#573195');
  assert.notEqual(shell('pidof', id), pid);
  console.log(`RN Fabric, Hermes, Clay, press, native animation, scroll, TextInput, AsyncStorage across restart OK (${shell('getprop', 'ro.product.cpu.abi')})`);
} finally {
  if (installing && shell('pm', 'list', 'packages', id) === `package:${id}`) adb('uninstall', id);
  rmSync(work, {recursive: true, force: true});
}
