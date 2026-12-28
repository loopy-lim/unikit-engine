import assert from 'node:assert/strict';
import {execFile, execFileSync} from 'node:child_process';
import {copyFileSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {promisify} from 'node:util';
import {project} from '../../src/project.mjs';
import {bundleMacApp} from '../../src/macos.mjs';

if (process.platform !== 'darwin') throw new Error('Requires macOS');
const https = process.argv.includes('--https');
const root = mkdtempSync(join(tmpdir(), 'unikit-remote-'));
const green = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAB4AAAAUAQMAAACgZR+HAAAAA1BMVEUA/wA0XsCoAAAADElEQVQI12NgoD0AAABkAAFXRyNqAAAAAElFTkSuQmCC', 'base64');
const blue = Buffer.from('R0lGODlhHgAUAPAAAAAA/wAAACH5BAAAAAAALAAAAAAeABQAAAIXhI+py+0Po5y02ouz3rz7D4biSJZmUgAAOw==', 'base64');
const requests = [];
const closed = new Set();
let replacement;
const server = createServer((req, res) => {
  const name = req.url.slice(1).split('?')[0];
  requests.push(name);
  assert.equal(req.method, 'GET');
  assert.equal(req.headers.cookie, undefined);
  res.setHeader('Set-Cookie', 'privateMarker=1');
  res.setHeader('Content-Type', name === 'blue' ? 'image/gif' : 'Image/PNG; fixture=1');
  if (name === 'redirect') res.writeHead(302, {Location: '/forbidden'});
  if (name === 'large') {
    res.setHeader('Content-Length', 16 * 1024 * 1024 + 1);
    res.write(Buffer.concat([green, Buffer.alloc(8192)]));
    res.on('close', () => closed.add(name));
    return;
  }
  if (['slow', 'remove', 'pending-size'].includes(name)) {
    res.write(green.subarray(0, 4));
    res.on('close', () => {
      closed.add(name);
      if (closed.has('remove') && closed.has('slow')) replacement?.end(blue);
    });
  } else if (name === 'blue' && !(closed.has('remove') && closed.has('slow'))) {
    replacement = res;
  } else if (name === 'green') setTimeout(() => res.end(green), 900);
  else res.end(['invalid', 'blue'].includes(name) ? blue : green);
});
try {
  if (!https) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    writeFileSync(join(root, 'base.js'), `export default 'http://127.0.0.1:${server.address().port}';`);
  }
  for (const file of ['package.json', 'bun.lock']) copyFileSync(`runtime/js/${file}`, join(root, file));
  execFileSync('bun', ['install', '--ignore-scripts', '--frozen-lockfile'], {cwd: root});
  writeFileSync(join(root, 'babel.config.js'), "module.exports = {presets: ['module:@react-native/babel-preset']};\n");
  copyFileSync(https ? 'test/macos/https.js' : 'test/remote-images/index.js', join(root, 'index.js'));
  writeFileSync(join(root, 'app.json'), JSON.stringify({name: https ? 'HTTPS' : 'Remote'}));
  const p = project(root);
  const bundle = await bundleMacApp(p, root);
  const env = {...process.env};
  for (const [command, ...args] of [[resolve('.build/portable/mac-remote-test')],
    ['bun', resolve('runtime/portable/bun.mjs'), resolve('.build/portable/bun-app-test.node')]]) {
    requests.length = 0;
    closed.clear();
    replacement = undefined;
    delete env.UNIKIT_DESKTOP_IMAGE_LOOPBACK_PORT;
    const run = async () => {
      const {stdout, stderr} = await promisify(execFile)(command,
        [...args, resolve('runtime/portable/init.js'), bundle, p.app], {cwd: root, env, timeout: 25000});
      assert.doesNotMatch(stdout + stderr, /privateMarker/);
      process.stdout.write(stdout);
    };
    await run();
    if (https) continue;
    assert.deepEqual(requests, []);
    env.UNIKIT_DESKTOP_IMAGE_LOOPBACK_PORT = String(server.address().port);
    await run();
    assert.deepEqual(requests.sort(), ['blue', 'green', 'invalid', 'large', 'pending-size', 'redirect', 'remove', 'slow']);
    assert.deepEqual([...closed].sort(), ['large', 'pending-size', 'remove', 'slow']);
    console.log('DEDUP MIME LIMIT NO_REDIRECT CANCEL SHUTDOWN OK');
  }
} finally {
  server.close();
  server.closeAllConnections();
  rmSync(root, {recursive: true, force: true});
}
