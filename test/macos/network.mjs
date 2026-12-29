import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {supportDirectory} from '../../src/updates.mjs';

const ios = process.argv.includes('--ios');
if (ios && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(process.env.SIMULATOR_UDID ?? '')) throw new Error('Specify one iOS simulator through SIMULATOR_UDID');
const android = process.argv.includes('--android');
if (android && (ios || !/^emulator-\d+$/.test(process.env.ANDROID_SERIAL))) throw new Error('Specify one Android emulator through ANDROID_SERIAL');
const rust = ios || android || process.argv.includes('--rust');
const androidEngine = process.argv.includes('--clay') ? 'clay' : 'rust';
const androidId = 'dev.unikit.networktest';
let androidRunning = false;
const root = realpathSync(mkdtempSync(join(tmpdir(), 'unikit-network-')));
const id = `dev.unikit.network-${randomUUID()}`;
const exec = (command, args) => execFileSync(command, args, {cwd: root, timeout: 60000});
const watcher = join(root, 'watch');
const host = join(root, 'dist/Network.app/Contents/MacOS/rn-host');
const unfinished = new Map();
const requests = [];
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const server = createServer(async (req, res) => {
  requests.push(req.url);
  switch (req.url) {
    case '/echo': {
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) body += chunk;
      if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json') return res.writeHead(400).end();
      return res.writeHead(201, {'x-result': 'ok', 'set-cookie': 'session=private'}).end(body);
    }
    case '/delete': return res.writeHead(req.method === 'DELETE' ? 204 : 400).end();
    case '/cookies': case '/private/read': return res.end(req.headers.cookie || '');
    case '/cookies/set': return res.writeHead(200, {'set-cookie': ['session=updated; Path=/; HttpOnly', 'path=only; Path=/private']}).end();
    case '/cookies/delete': return res.writeHead(200, {'set-cookie': 'session=; Path=/; Max-Age=0'}).end();
    case '/blob': {
      const body = await new Response(req).arrayBuffer();
      if (req.method !== 'PUT' || req.headers['content-type'] !== 'application/octet-stream' ||
          new Uint8Array(body).join(',') !== '0,128,255,5') return res.writeHead(400).end();
      return res.writeHead(200, {'content-type': 'text/plain; charset=utf-8'}).end('한글 🚆');
    }
    case '/form': {
      try {
        const form = await new Response(req, {headers: req.headers}).formData();
        assert.deepEqual(form.getAll('tag'), ['하나', 'two']);
        assert.equal(form.get('file').name, 'upload.bin');
        assert.equal(form.get('file').type, 'application/octet-stream');
        assert.deepEqual(Buffer.from(await form.get('file').arrayBuffer()), Buffer.from([0, 128, 255, 5]));
        assert.deepEqual(Buffer.from(await form.get('photo').arrayBuffer()), Buffer.from([0, 1, 255]));
        assert.deepEqual(Buffer.from(await form.get('asset').arrayBuffer()), png);
        return res.end('ok');
      } catch (error) { return res.writeHead(400).end(error.message); }
    }
    case '/image':
      if (req.headers.cookie || req.headers['x-image'] !== 'yes') return res.writeHead(403).end();
      return res.writeHead(200, {'content-type': 'image/png'}).end(png);
    case '/bytes': return res.writeHead(200, {'content-type': 'application/octet-stream'}).end(Buffer.from([0, 128, 255]));
    case '/text': return res.end('한글');
    case '/redirect': return res.writeHead(302, {location: '/blocked'}).end();
    case '/oversize': return res.writeHead(200, {'content-length': 4194305}).flushHeaders();
    case '/slow': case '/abort': case '/pending':
      unfinished.set(req.url, res);
      return res.flushHeaders();
    default: return res.writeHead(404).end('not found');
  }
});

try {
  for (const file of ['package.json', 'bun.lock']) copyFileSync(`runtime/js/${file}`, join(root, file));
  exec('bun', ['install', '--ignore-scripts', '--frozen-lockfile']);
  if (!rust) exec('/usr/bin/swiftc', [resolve('test/macos/installed.swift'), '-o', watcher]);
  const require = createRequire(join(root, 'package.json'));
  const {Server} = createRequire(require.resolve('react-native'))('ws');
  const sockets = new Server({server, path: '/socket'});
  sockets.on('connection', socket => socket.on('message', value => socket.send(value)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = String(server.address().port);
  const origin = `http://127.0.0.1:${port}`;
  const external = process.argv.includes('--https') ? 'https://example.com/' : null;
  const system = ios ? 'iOS' : android ? 'Android' : {darwin: 'macOS', linux: 'Linux', win32: 'Windows'}[process.platform];
  writeFileSync(join(root, 'server.js'), `export const origin = '${origin}', external = ${JSON.stringify(external)}, systemName = '${system}';`);
  writeFileSync(join(root, 'babel.config.js'), "module.exports = {presets: ['module:@react-native/babel-preset']};\n");
  writeFileSync(join(root, 'app.json'), JSON.stringify({name: 'Network'}));
  writeFileSync(join(root, 'sample.png'), png);
  copyFileSync('test/macos/network.js', join(root, 'index.js'));
  const archive = process.argv.find(arg => arg.endsWith('.tgz'));
  if (archive) exec('bun', ['add', '--ignore-scripts', resolve(archive)]);
  const cli = archive ? join(root, 'node_modules/.bin/unikit-engine') : resolve('bin/unikit-engine.mjs');
  const app = join(root, 'Network.app');
  const runner = join(root, 'ios-network');
  if (ios) {
    exec(process.execPath, [cli, 'package', root, '--platform', 'ios', '--engine', 'rust', '--id', 'dev.unikit.network', '--output', app]);
    const target = process.env.UNIKIT_IOS_TARGET_DIR ?? resolve('.build/ios-host/cargo-target');
    exec('xcrun', ['--sdk', 'iphonesimulator', 'swiftc', '-parse-as-library', '-target', 'arm64-apple-ios17.0-simulator',
      '-import-objc-header', resolve('runtime/rust/ios/bridge.h'), resolve('runtime/rust/ios/Sources/HostBridge.swift'),
      resolve('test/rust/ios/network.swift'), join(target, 'aarch64-apple-ios-sim/debug/libunikit_ios_host.a'),
      '-framework', 'UIKit', '-framework', 'AudioToolbox', '-framework', 'JavaScriptCore', '-o', runner]);
  }
  if (android) {
    const apk = join(root, 'Network.apk');
    execFileSync(process.execPath, [cli, 'package', root, '--platform', 'android', '--engine', androidEngine, ...(androidEngine === 'clay' ? ['--standalone'] : []), '--id', androidId, '--output', apk],
      {env: {...process.env, UNIKIT_ANDROID_TEST_PORT: port}, timeout: 180000});
    exec('adb', ['install', '-r', apk]);
  }
  for (const engine of ios ? ['ios-jsc'] : android ? [`android-${androidEngine}`] : rust ? ['rust'] : archive ? ['hermes-rustra'] : ['hermes-rustra', 'hermes']) {
    requests.length = 0;
    unfinished.clear();
    const flags = archive ? [] : ['--engine', engine === 'hermes' ? engine : 'legacy'];
    if (!rust) exec(process.execPath, [cli, 'build', '--id', id, ...flags]);
    let pid;
    if (android) {
      exec('adb', ['shell', 'am', 'start', '-W', '-S', '-n', `${androidId}/dev.unikit.host.UnikitActivity`]);
      androidRunning = true;
      pid = exec('adb', ['shell', 'pidof', androidId]).toString().trim();
      assert.match(pid, /^\d+$/);
    }
    const args = ios ? ['simctl', 'spawn', process.env.SIMULATOR_UDID, runner, app]
      : android ? ['logcat', '--pid=' + pid, '-s', 'UnikitJS:*', 'UnikitHost:E']
      : rust ? [resolve('test/rust/network.mjs'), root] : [];
    const prefix = ios ? 'SIMCTL_CHILD_' : '';
    const child = spawn(ios ? 'xcrun' : android ? 'adb' : rust ? process.execPath : host, args, {cwd: tmpdir(), timeout: 30000,
      env: {...process.env, PATH: rust ? process.env.PATH : '/usr/bin:/bin',
        [prefix + 'UNIKIT_DESKTOP_XHR_LOOPBACK_PORT']: port, [prefix + 'UNIKIT_DESKTOP_WS_LOOPBACK_PORT']: port}});
    let log = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => {
      log += data;
      if (log.includes('RN_NETWORK_FAILED') || (android && seen && log.includes('RN_NETWORK_OK'))) child.kill();
    });
    let seen;
    const pending = req => {
      if (req.url !== '/pending') return;
      if (ios) writeFileSync(join(root, 'close'), '');
      else if (android) {
        seen = true;
        exec('adb', ['shell', 'am', 'force-stop', androidId]);
        androidRunning = false;
        if (log.includes('RN_NETWORK_OK')) child.kill();
      } else if (rust) child.stdin.end('close\n');
      else seen = once(spawn(watcher, [host, String(child.pid)]), 'close');
    };
    server.on('request', pending);
    const end = await once(child, 'close');
    server.off('request', pending);
    assert.deepEqual(end, android && seen ? [null, 'SIGTERM'] : [0, null], log);
    if (!rust) assert.deepEqual(await seen, [0, null], log);
    assert.match(log, /RN_NETWORK_OK/);
    assert.ok(!requests.includes('/blocked'));
    if (ios || android) assert.equal(requests.filter(url => url === '/image').length, 1);
    assert.deepEqual([...unfinished.keys()], ['/slow', '/abort', '/pending']);
    const signal = AbortSignal.timeout(3000);
    for (const [url, response] of unfinished) {
      if (!response.closed) {
        await once(response, 'close', {signal}).catch(error => {
          throw new Error(`${engine}: ${url} still connected after shutdown`, {cause: error});
        });
      }
      assert.equal(response.writableFinished, false, `${url} was not interrupted`);
    }
    console.log(engine, 'FETCH UTF8 JSON ARRAYBUFFER XHR BLOB FILEREADER MULTIPART COOKIES TIMEOUT ABORT POLICY WEBSOCKET SHUTDOWN OK');
  }
} finally {
  server.closeAllConnections();
  server.close();
  rmSync(root, {recursive: true, force: true});
  if (!rust) rmSync(supportDirectory(id), {recursive: true, force: true});
  if (androidRunning) execFileSync('adb', ['shell', 'am', 'force-stop', androidId], {timeout: 10000});
}
