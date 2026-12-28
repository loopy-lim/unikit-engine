import assert from 'node:assert/strict';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

if (process.platform !== 'darwin') throw new Error('Requires macOS');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'unikit-hermes-')));
const cli = resolve('bin/unikit-engine.mjs');
const watcher = join(root, 'watch');
const engines = process.argv.includes('--rustra') ? ['hermes', 'hermes-rustra'] : ['hermes'];
const exec = (command, args) => execFileSync(command, args, {cwd: root, encoding: 'utf8', timeout: 60000});
try {
  for (const file of ['package.json', 'bun.lock']) copyFileSync(`runtime/js/${file}`, join(root, file));
  exec('bun', ['install', '--ignore-scripts', '--frozen-lockfile']);
  exec('/usr/bin/swiftc', [resolve('test/macos/installed.swift'), '-o', watcher]);
  writeFileSync(join(root, 'babel.config.js'), "module.exports = {presets: ['module:@react-native/babel-preset']};\n");
  writeFileSync(join(root, 'app.json'), JSON.stringify({name: 'Probe'}));
  writeFileSync(join(root, 'failure.js'), 'throw new Error("expected Hermes failure");\n');
  copyFileSync('test/macos/resources/rustra.js', join(root, 'rustra.js'));
  writeFileSync(join(root, 'index.js'), `
    import React from 'react';
    import {Animated, AppRegistry, Text} from 'react-native';
    if (!globalThis.HermesInternal || globalThis.Bun) throw new Error('Wrong JS engine');
    function Probe() {
      const value = React.useRef(new Animated.Value(0)).current;
      React.useEffect(() => {
        const timer = setTimeout(() => requestAnimationFrame(() => {
          Animated.timing(value, {duration: 100, toValue: 1, useNativeDriver: true}).start(({finished}) => {
            if (finished) console.log('HERMES_NATIVE_FINISHED');
          });
        }), 480);
        return () => clearTimeout(timer);
      }, [value]);
      return <Animated.View style={{opacity: value}}><Text>Hermes</Text></Animated.View>;
    }
    AppRegistry.registerComponent('Probe', () => Probe);
  `);
  for (const engine of engines) {
    const flags = ['--engine', engine];
    const rustra = engine === 'hermes-rustra';
    exec(process.execPath, [cli, 'build', ...flags, ...(rustra ? ['--entry', 'rustra.js'] : [])]);
    const app = join(root, 'dist/Probe.app');
    const host = join(app, 'Contents/MacOS/rn-host');
    const resources = join(app, 'Contents/Resources');
    for (const name of ['init', 'app.bundle']) {
      assert.ok(!existsSync(join(resources, name + '.js')));
      assert.equal(readFileSync(join(resources, name + '.hbc')).readUInt32LE(8), 99);
    }
    exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
    const links = exec('/usr/bin/otool', ['-L', host]);
    assert.match(links, /@executable_path\/\.\.\/Frameworks\/libhermesvm\.dylib/);
    assert.doesNotMatch(links, /JavaScriptCore|\/opt\/homebrew/);
    const child = spawn(host, [], {cwd: tmpdir(), env: {...process.env, PATH: '/usr/bin:/bin'}, timeout: 20000});
    let log = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log += chunk; });
    const watch = spawn(watcher, [host, String(child.pid)]);
    const [exit, seen] = await Promise.all([once(child, 'close'), once(watch, 'close')]);
    assert.deepEqual(exit, [0, null], log);
    assert.deepEqual(seen, [0, null], log);
    assert.match(log, /HERMES_NATIVE_FINISHED/);
    assert.doesNotMatch(log, /Falling back to JS-based animation/);
    assert.equal(log.includes('RUSTRA_HERMES_ADD_OK'), rustra);
    const failed = spawnSync(process.execPath, [cli, 'dev', ...flags, '--entry', 'failure.js'],
      {cwd: root, encoding: 'utf8', timeout: 20000});
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stderr, /expected Hermes failure/);
    console.log(engine, 'BYTECODE METAL TIMER RAF NATIVE_ANIMATED EXIT SIGNATURE ENTRY_ERROR OK');
  }
} finally {
  rmSync(root, {recursive: true, force: true});
}
