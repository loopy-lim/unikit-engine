import assert from 'node:assert/strict';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {copyFileSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {project} from '../../src/project.mjs';
import {bundlePortableApp} from '../../src/portable-bundle.mjs';
import {createSurface, rustHost} from '../../src/rust.mjs';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'unikit-rust-test-')));
const steps = ['increase', 'jump', 'wheel', 'end', 'last', 'toggle', 'ask', 'confirm', 'prompt', 'compose', 'cut', 'paste', 'accept', 'resize', 'done'];
let step = 0;
function flatten(nodes, parent) {
  return nodes.flatMap(node => {
    const entry = {...node, parent};
    return [entry, ...flatten(node.children, entry)];
  });
}

function requireWindowSession() {
  if (process.platform !== 'darwin') return;
  const session = spawnSync('/bin/launchctl', ['print', `gui/${process.getuid()}`], {encoding: 'utf8'});
  assert.equal(session.status, 0, `Rust window checks need a macOS GUI session for uid ${process.getuid()}: ${(session.stderr || '').trim() || session.error}`);
}

async function verify(code, imageRoot) {
  requireWindowSession();
  const child = spawn(rustHost(), ['Counter', join(root, 'assets'), '--hidden'], {stdio: ['pipe', 'pipe', 'inherit'], timeout: 30000,
    env: {...process.env, UNIKIT_IMAGE_CACHE: imageRoot}});
  const exit = once(child, 'close');
  const send = message => child.stdin.write(JSON.stringify(message) + '\n');
  let latest, clipboard, events = 0, last;
  const shortcut = key => send({type: 'key', key, ctrl: process.platform !== 'darwin', meta: process.platform === 'darwin'});
  const surface = createSurface('Counter', code, message => {
    if (message.type === 'commit') latest = message;
    send(message);
  }, undefined, {imageRoot, clipboard: {setString(value) { clipboard = value; }, async getString() { return clipboard; }}});
  try {
    for await (const line of createInterface({input: child.stdout})) {
      const event = JSON.parse(line);
      events++;
      last = event.type;
      surface.receive(event);
      if (event.type !== 'layout' || event.revision !== latest.revision) continue;
      const nodes = flatten(latest.tree);
      const text = nodes.filter(node => node.name === 'RCTRawText').map(node => node.props.text).join('');
      const byID = id => nodes.find(node => node.props.testID === id);
      function click(node) {
        assert.ok(node?.props.onClick, `Expected clickable ${steps[step]}`);
        const [, x, y, w, h] = event.boxes.find(([tag]) => tag === node.tag);
        assert.ok(w > 0 && h > 0, `Empty ${steps[step]} target`);
        send({type: 'click', x: x + w / 2, y: y + h / 2});
        step++;
      }
      switch (steps[step]) {
        case 'increase':
          assert.match(text, /서울 0/);
          if (!text.includes('Image ready')) break;
          if (!text.includes('Remote ready')) break;
          if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(latest.tree), {flag: 'wx'});
          click(byID('increase'));
          break;
        case 'jump':
          if (text.includes('서울 1')) click(byID('jump'));
          break;
        case 'wheel': {
          if (!text.includes('Scroll: 90')) break;
          const [, x, y, w, h] = event.boxes.find(([tag]) => tag === byID('scroll').tag);
          send({type: 'wheel', point: [x + w / 2, y + h / 2], delta: [0, 30]});
          step++;
          break;
        }
        case 'end':
          if (text.includes('Scroll: 120')) click(byID('end'));
          break;
        case 'last':
          if (text.includes('Scroll: 180')) click(byID('last'));
          break;
        case 'toggle':
          if (text.includes('Scroll: 180 clicked') && text.includes('List: 800')) click(byID('toggle'));
          break;
        case 'ask':
          if (byID('ask')) {
            assert.match(text, /Ask from provider/);
            assert.equal(byID('popup').parent, undefined);
            click(byID('ask'));
          }
          break;
        case 'confirm': {
          let button = nodes.find(node => node.props.text === 'Confirm update');
          if (!button) break;
          while (button && !button.props.onClick) button = button.parent;
          click(button);
          break;
        }
        case 'prompt':
          if (byID('prompt') && !text.includes('Confirm update')) click(byID('prompt'));
          break;
        case 'compose':
          if (!nodes.some(node => node.name === 'RCTSinglelineTextInputView')) break;
          send({type: 'ime', preedit: '하'});
          send({type: 'ime', commit: '한글🚆'});
          step++;
          break;
        case 'cut':
          if (!nodes.some(node => node.name === 'RCTSinglelineTextInputView' && node.props.text === '한글🚆')) break;
          shortcut('a');
          shortcut('x');
          step++;
          break;
        case 'paste':
          if (!nodes.some(node => node.name === 'RCTSinglelineTextInputView' && node.props.text === '')) break;
          assert.equal(clipboard, '한글🚆');
          shortcut('v');
          step++;
          break;
        case 'accept': {
          if (!nodes.some(node => node.name === 'RCTSinglelineTextInputView' && node.props.text === '한글🚆')) break;
          let button = nodes.find(node => node.props.text === 'OK');
          while (button && !button.props.onClick) button = button.parent;
          click(button);
          break;
        }
        case 'resize':
          if (!text.includes('Confirmed: 한글🚆')) break;
          step++;
          send({type: 'resize', width: 560, height: 440});
          break;
        case 'done':
          if (!text.includes('Width: 560')) break;
          step++;
          child.stdin.end();
          break;
      }
    }
    const closed = await exit;
    assert.equal(closed[1], null, `Rust window host ended by ${closed[1]} at ${steps[step]} after ${events} events; last ${last || 'none'}`);
    assert.deepEqual(closed, [0, null], `Rust window stopped at ${steps[step]}`);
    assert.equal(step, steps.length);
    console.log('Rust desktop: RN press, scrollTo, wheel, scrollToEnd, FlatList scrollToIndex, DOM, resize, switch, modal, alert, Korean IME prompt and clipboard shortcuts passed');
  } finally {
    try { await surface.close(); } finally { child.kill(); }
  }
}

try {
  for (const name of ['package.json', 'bun.lock']) copyFileSync(`runtime/js/${name}`, join(root, name));
  execFileSync('bun', ['install', '--ignore-scripts', '--frozen-lockfile'], {cwd: root});
  writeFileSync(join(root, 'babel.config.js'), "module.exports = {presets: ['module:@react-native/babel-preset']};\n");
  writeFileSync(join(root, 'sample.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  writeFileSync(join(root, 'prelude.js'), 'globalThis.beforeEntry = true;');
  writeFileSync(join(root, 'metro.config.js'), `
    const {getDefaultConfig, mergeConfig} = require('@react-native/metro-config');
    module.exports = mergeConfig(getDefaultConfig(__dirname), {serializer: {
      getModulesRunBeforeMainModule(entry) {
        if (entry !== 'index.js') throw new Error('Unexpected Metro entry: ' + entry);
        return [require.resolve('react-native/setup-env'), require.resolve('./prelude')];
      },
    }});
  `);
  copyFileSync('test/rust/app.js', join(root, 'index.js'));
  const file = await bundlePortableApp(project(root, {app: 'Counter'}), root);
  const requests = [];
  const server = createServer((req, res) => {
    requests.push([req.url, req.headers['x-probe'], req.headers.cookie]);
    res.writeHead(200, {'content-type': 'image/png'}).end(readFileSync(join(root, 'sample.png')));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  process.env.UNIKIT_DESKTOP_XHR_LOOPBACK_PORT = String(port);
  try {
    await verify(`globalThis.imageOrigin = 'http://127.0.0.1:${port}';\n` + readFileSync(file, 'utf8'), mkdtempSync(join(root, 'images-')));
    assert.deepEqual(requests.sort(), [['/one', undefined, undefined], ['/two', 'yes', undefined]]);
  } finally {
    server.closeAllConnections();
    server.close();
    delete process.env.UNIKIT_DESKTOP_XHR_LOOPBACK_PORT;
  }
  writeFileSync(join(root, 'index.js'), `
    import React, {useLayoutEffect, useRef} from 'react';
    import {AppRegistry, View} from 'react-native';
    require('./prelude');
    function Probe() {
      const ref = useRef(null);
      useLayoutEffect(() => {
        ref.current.measure((x, y, width, height) => {
          if (width !== 100 || height !== 80) throw new Error('incorrect initial measure');
          setTimeout(() => { throw new Error('expected timer failure'); }, 10);
        });
        return () => console.log('SURFACE_UNMOUNTED');
      }, []);
      return <View ref={ref} style={{width: 100, height: 80}} />;
    }
    AppRegistry.registerComponent('Counter', () => Probe);
  `);
  const probe = spawnSync(process.execPath, ['bin/unikit-engine.mjs', 'dev', root, '--engine', 'rust', '--app', 'Counter'],
    {encoding: 'utf8', timeout: 30000});
  assert.equal(probe.status, 1, probe.stderr);
  assert.match(probe.stderr, /expected timer failure/);
  assert.match(probe.stdout, /SURFACE_UNMOUNTED/);
  console.log('Rust CLI: initial measure and unmount after timer failure passed');
  const cli = resolve('bin/unikit-engine.mjs');
  const flags = [root, '--engine', 'rust', '--app', 'Counter'];
  const options = {encoding: 'utf8', timeout: 30000, env: {...process.env, XDG_CACHE_HOME: join(root, 'cache')}};
  execFileSync(process.execPath, [cli, 'build', ...flags], options);
  const dir = join(root, 'Portable App');
  execFileSync(process.execPath, [cli, 'package', ...flags, '--id', 'dev.unikit.test', '--output', dir], options);
  const duplicate = spawnSync(process.execPath, [cli, 'package', ...flags, '--id', 'dev.unikit.test', '--output', dir], options);
  assert.match(duplicate.stderr, /already exists/);
  writeFileSync(join(root, 'index.js'), 'throw new Error("must not rebundle");');
  const run = spawnSync(process.execPath, [cli, 'run', ...flags], options);
  assert.match(run.stderr, /expected timer failure/);
  assert.match(run.stdout, /SURFACE_UNMOUNTED/);
  const moved = join(root, '-Moved App');
  renameSync(dir, moved);
  if (process.platform !== 'win32') symlinkSync('-Moved App/start', join(root, 'launch'));
  const portable = process.platform === 'win32'
    ? spawnSync(join(moved, 'node.exe'), [join(moved, 'src/rust-start.mjs')], options)
    : spawnSync(join(root, 'launch'), [], {...options, cwd: tmpdir(), env: {...options.env, PATH: '/usr/bin:/bin'}});
  assert.match(portable.stderr, /expected timer failure/);
  assert.match(portable.stdout, /SURFACE_UNMOUNTED/);
  console.log('Rust CLI: cached build and self-contained package ran without Metro');
} finally {
  rmSync(root, {recursive: true, force: true});
}
