import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir, totalmem} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {json} from '../../src/project.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'unikit-rustra-'));
const app = join(tmp, 'app');
const output = join(tmp, 'package');
const example = join(root, 'examples/rustra-random');
const plugin = json(join(example, 'package.json')).name;
const cli = [join(root, 'bin/unikit-engine.mjs')];
const device = join(root, 'examples/rustra-device-info');
const memory = json(join(device, 'package.json')).name;
const args = [app, '--rustra-plugin', plugin, '--rustra-plugin', memory];
const env = {...process.env, XDG_CACHE_HOME: join(tmp, 'cache'), XDG_DATA_HOME: join(tmp, 'data')};
delete env.UNIKIT_DESKTOP_HOST;
let build;
try {
  mkdirSync(app);
  const {dependencies: {react, 'react-native': rn}, devDependencies} = json(join(root, 'test/lists/package.json'));
  writeFileSync(join(app, 'package.json'), JSON.stringify({name: 'RandomDemo', private: true, devDependencies,
    dependencies: {react, 'react-native': rn, 'react-native-get-random-values': '1.11.0', [plugin]: `file:${example}`,
      'react-native-device-info': '15.0.2', [memory]: `file:${device}`}}));
  writeFileSync(join(app, 'index.js'), `
    require('react-native-get-random-values');
    const {AppRegistry, NativeModules, Text} = require('react-native');
    const React = require('react');
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const data = NativeModules.RNGetRandomValues.getRandomBase64(8);
    if (!bytes.some(Boolean) || !/^[a-zA-Z0-9+/]{11}=$/.test(data)) throw new Error('Invalid random data');
    const {getTotalMemorySync, getUsedMemorySync} = require('react-native-device-info');
    const total = getTotalMemorySync(), used = getUsedMemorySync();
    if (!(used > 0 && used <= total)) throw new Error('Invalid process memory');
    AppRegistry.registerComponent('RandomDemo', () => () => React.createElement(Text, null, 'Rustra random OK RAM=' + total));
  `);
  writeFileSync(join(app, 'babel.config.js'), "module.exports = {presets: ['module:@react-native/babel-preset']};\n");
  execFileSync('bun', ['install', '--ignore-scripts'], {cwd: app, stdio: 'inherit'});
  const doctor = (...args) => JSON.parse(execFileSync(process.execPath, [...cli, 'doctor', ...args], {env, encoding: 'utf8'}));
  assert.equal(doctor(app).rustraPlugins[0].status, 'disabled');
  const plan = doctor(...args);
  assert.deepEqual(plan.rustraPlugins.map(p => p.status), ['selected', 'selected']);
  assert.equal(plan.nativePackages.find(dep => dep.name === 'react-native-device-info').plugin, memory);
  assert.notEqual(plan.pluginKey, doctor(app, '--rustra-plugin', plugin).pluginKey);
  assert.match(plan.pluginKey, /^[0-9a-f]{64}$/);
  build = join(root, '.build/rustra-plugins', plan.pluginKey);
  assert.equal(plan.nativePackages.find(dep => dep.name === 'react-native-get-random-values').plugin, plugin);
  execFileSync(process.execPath, [...cli, 'package', ...args, '--id', 'dev.unikit.random', '--output', output], {env, stdio: 'inherit'});
  assert.equal(doctor(...args).hostBuilt, true);
  const mismatch = spawnSync(process.execPath, [...cli, 'run', app, '--output', output], {env, encoding: 'utf8', timeout: 10000});
  assert.match(mismatch.stderr, /Incompatible Rustra plugins/);
  const input = JSON.stringify({type: 'size', width: 400, height: 400, scale: 1, dark: false}) + '\n';
  const result = execFileSync(join(output, 'unikit-hermes'), ['RandomDemo', output, join(tmp, 'test.sqlite')],
    {env, input, encoding: 'utf8', timeout: 15000});
  assert.ok(result.includes(`Rustra random OK RAM=${totalmem()}`), result);
  const bundle = join(tmp, 'build');
  execFileSync(process.execPath, [...cli, 'build', ...args, '--output', bundle], {env, stdio: 'inherit'});
  rmSync(join(build, 'unikit-hermes'));
  mkdirSync(plan.data, {recursive: true, mode: 0o700});
  writeFileSync(join(bundle, 'unikit-fabric'), `#!/bin/sh
printf '%s' '${input}' | "$(dirname "$0")/unikit-hermes" "$@"
`);
  const pinned = execFileSync(process.execPath, [...cli, 'run', ...args, '--output', bundle],
    {env, encoding: 'utf8', timeout: 15000});
  assert.match(pinned, /Rustra random OK/);
  assert.equal(doctor(...args).hostBuilt, false);
  console.log('Rustra plugin: RN API → Hermes → Rust → Fabric commit, pinned build/run OK');
} finally {
  rmSync(tmp, {recursive: true, force: true});
  if (build) rmSync(build, {recursive: true, force: true});
}
