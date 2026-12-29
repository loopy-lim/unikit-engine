import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const serial = process.env.ANDROID_SERIAL;
assert.match(serial ?? '', /^emulator-\d+$/, 'Set ANDROID_SERIAL to the dedicated 1080×2400 @420 dpi emulator');
const id = `dev.unikit.claytest${randomBytes(6).toString('hex')}`;
const adb = (...args) => execFileSync('adb', ['-s', serial, ...args], {timeout: 30000, maxBuffer: 16 * 1024 * 1024});
const shell = (...args) => adb('shell', ...args).toString().trim();
const run = (...args) => execFileSync(process.execPath, args, {timeout: 240000, encoding: 'utf8'});
assert.equal(shell('getprop', 'ro.product.cpu.abi'), 'arm64-v8a');
assert.match(shell('wm', 'size'), /1080x2400$/);
assert.match(shell('wm', 'density'), /420$/);
const work = mkdtempSync(join(tmpdir(), 'clay-android-'));
const apk = join(work, 'Counter.apk'), screen = join(work, 'screen.png');
const foreground = () => assert.ok(shell('dumpsys', 'activity', 'activities').split('\n').some(line => line.includes('topResumedActivity=') && line.includes(`${id}/`)), 'Clay test activity is not in front');
const input = (...args) => { foreground(); shell('input', ...args); };
function start() {
  assert.match(shell('am', 'start', '-S', '-W', '-n', `${id}/dev.unikit.host.UnikitActivity`), /Status: ok/);
}
async function pixel(x, y, expected) {
  const deadline = Date.now() + 20000;
  let color;
  do {
    foreground();
    writeFileSync(screen, adb('exec-out', 'screencap', '-p'));
    color = run('test/rust/android-host/pixel.mjs', screen, String(x), String(y)).trim().split('\n').at(-1);
    if (color === expected) return;
    await delay(120);
  } while (Date.now() < deadline);
  assert.equal(color, expected, `Unexpected pixel at ${x},${y}`);
}
let installed = false;
try {
  run('test/rust/mobile.mjs', 'android', apk, '--clay', '--id', id);
  const entries = execFileSync('unzip', ['-Z1', apk], {encoding: 'utf8'}).split(/\r?\n/);
  for (const name of ['lib/arm64-v8a/liblynx_clay_windowless.so', 'assets/clay/icudtl.dat', 'assets/clay/UNIKIT-CHANGES']) assert.ok(entries.includes(name));
  assert.match(adb('install', apk).toString(), /Success/);
  installed = true;
  start();
  await pixel(190, 575, '#2350ba');
  input('tap', '540', '630');
  await pixel(190, 575, '#167353');
  input('tap', '390', '907');
  for (let i = 0; i < 40 && !shell('dumpsys', 'input_method').includes('mInputShown=true'); i++) await delay(100);
  assert.match(shell('dumpsys', 'input_method'), /mInputShown=true/);
  input('text', 'Train');
  await pixel(610, 907, '#fac856');
  input('keyevent', '66');
  await pixel(529, 2195, '#f4f7fc');
  input('tap', '390', '1110');
  await pixel(529, 2195, '#b8e5d5');
  start();
  await pixel(190, 575, '#167353');
  console.log('Android Clay: RN APK, tap, keyboard, controlled input, animated scroll and storage across restart passed');
} finally {
  if (installed) adb('uninstall', id);
  rmSync(work, {recursive: true, force: true});
}
