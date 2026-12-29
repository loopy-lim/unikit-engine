import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {checkFabricApp, stageProject} from '../../src/fabric-mobile.mjs';

const udid = process.env.SIMULATOR_UDID;
assert.equal(process.platform, 'darwin', 'Use a Mac with Xcode');
assert.match(udid ?? '', /^[0-9a-f-]{36}$/i, 'Set SIMULATOR_UDID to one dedicated booted iPhone simulator');
assert.ok(process.argv[2], 'Pass a bare RN 0.89.1 project with Hermes and AsyncStorage installed');
const sim = (...args) => execFileSync('xcrun', ['simctl', ...args], {encoding: 'utf8', timeout: 30000});
const devices = JSON.parse(sim('list', 'devices', 'booted', '-j')).devices;
assert.ok(Object.values(devices).flat().some(d => d.udid === udid && d.deviceTypeIdentifier.includes('iPhone')));
const id = `dev.unikit.probe${randomBytes(8).toString('hex')}`;
assert.ok(!sim('listapps', udid).includes(id));
const work = mkdtempSync(join(tmpdir(), 'fabric-ios-test-'));
const root = join(work, 'fixture'), app = join(work, 'Fabric.app'), png = join(work, 'screen.png');
let installed = false;
try {
  stageProject(resolve(process.argv[2]), root, 'ios');
  copyFileSync('test/clay/fabric-app.js', join(root, 'probe.js'));
  execFileSync(process.execPath, ['bin/unikit-engine.mjs', 'build', root, '--platform', 'ios', '--entry', 'probe.js', '--id', id, '--output', app], {stdio: 'inherit'});
  checkFabricApp('ios', app, id);
  assert.ok(!existsSync(join(app, 'bridge.js')) && !existsSync(join(app, 'app.bundle.js')));
  execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
  sim('install', udid, app);
  installed = true;
  const log = join(sim('get_app_container', udid, id, 'data').trim(), 'tmp', 'fabric.log');
  assert.match(sim('launch', `--stderr=${log}`, udid, id), /: \d+/);
  const deadline = Date.now() + 30000;
  let presented = false, ready = false, samples;
  do {
    await delay(500);
    sim('io', udid, 'screenshot', '--type=png', png);
    const width = readFileSync(png).readUInt32BE(16);
    const points = [2, 3].flatMap(scale => [String(Math.floor(width / 2)), String(90 * scale)]);
    samples = execFileSync(process.execPath, ['test/rust/android-host/pixel.mjs', png, ...points], {encoding: 'utf8'});
    ready = samples.includes('#135795');
    presented = existsSync(log) && readFileSync(log, 'utf8').includes('UniKitFabric: Lynx + Clay frame');
  } while (!(ready && presented) && Date.now() < deadline);
  assert.ok(presented, 'Missing Clay presentation log');
  assert.ok(ready, `Missing RN Fabric, Hermes and AsyncStorage ready pixel: ${samples}`);
  console.log(`iOS Simulator (${process.arch}): RN Fabric, Hermes, Clay and AsyncStorage ready frame`);
  if (process.argv.includes('--ui')) {
    const pod = execFileSync('which', ['pod'], {encoding: 'utf8'}).trim();
    const ruby = join(dirname(pod), 'ruby');
    execFileSync(existsSync(ruby) ? ruby : 'ruby', ['test/clay/fabric-ios-ui.rb', work, id], {stdio: 'inherit'});
    execFileSync('xcodebuild', ['-project', join(work, 'Probe.xcodeproj'), '-scheme', 'Probe', '-destination',
      `platform=iOS Simulator,id=${udid}`, '-derivedDataPath', join(work, 'UIData'), '-parallel-testing-enabled', 'NO', 'test'], {stdio: 'inherit'});
  }
} finally {
  if (installed) sim('uninstall', udid, id);
  if (process.argv.includes('--ui') && sim('listapps', udid).includes(`${id}.uitests.xctrunner`)) sim('uninstall', udid, `${id}.uitests.xctrunner`);
  rmSync(work, {recursive: true, force: true});
}
