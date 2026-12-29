import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createImages} from '../src/rust-images.mjs';
import {createNetwork} from '../src/rust-network.mjs';

const executable = name => name + (process.platform === 'win32' ? '.exe' : '');
const networkBinary = fileURLToPath(new URL(`../runtime/rust/target/debug/${executable('unikit-network')}`, import.meta.url));
const hasNetworkBinary = existsSync(networkBinary);
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'unikit-transports-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function makeScript(dir, name, source) {
  const file = join(dir, name);
  writeFileSync(file, `#!/usr/bin/env node\n${source}`, {mode: 0o755});
  chmodSync(file, 0o755);
  return file;
}

function makeWorkerWrapper(dir, name, envOverrides) {
  return makeScript(dir, name, `
    import {spawn} from 'node:child_process';
    const child = spawn(${JSON.stringify(networkBinary)}, process.argv.slice(2), {
      stdio: 'inherit',
      env: {...process.env, ...${JSON.stringify(envOverrides)}},
    });
    for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => child.kill(sig));
    child.on('exit', (code, signal) => {
      if (signal) process.kill(process.pid, signal);
      process.exit(code ?? 1);
    });
  `);
}

function waitFor(predicate, timeoutMs = 4000, label = 'condition') {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      try {
        const value = predicate();
        if (value) return resolve(value);
      } catch (error) {
        return reject(error);
      }
      if (Date.now() - start >= timeoutMs) return reject(new Error(`Timed out waiting for ${label}`));
      setTimeout(check, 10);
    };
    check();
  });
}

function createWsServer(t) {
  const upgraded = [];
  const closedSockets = [];
  const closeCodes = [];
  const hangSockets = [];
  const server = createServer((req, res) => {
    res.writeHead(404).end();
  });
  server.on('upgrade', (req, socket) => {
    upgraded.push(req.url);
    socket.on('end', () => socket.destroy());
    socket.on('close', () => closedSockets.push(req.url));
    if (req.url === '/hang') {
      hangSockets.push(socket);
      socket.resume();
      return;
    }
    const key = req.headers['sec-websocket-key'];
    const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    let buf = Buffer.alloc(0);
    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        const masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          offset = 10;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length < offset + maskLen + len) return;
        const mask = masked ? buf.subarray(offset, offset + 4) : null;
        const payload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + len));
        if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
        buf = buf.subarray(offset + maskLen + len);
        if (opcode === 0x8) {
          const code = payload.length >= 2 ? payload.readUInt16BE(0) : null;
          closeCodes.push({url: req.url, code, reason: payload.subarray(2).toString('utf8')});
          const header = Buffer.from([0x88, payload.length]);
          socket.end(Buffer.concat([header, payload]));
        }
      }
    });
  });
  t.after(() => {
    for (const s of hangSockets) s.destroy();
    server.closeAllConnections();
    server.close();
  });
  return {server, upgraded, closedSockets, closeCodes};
}

test('JS WebSocket local write failure aborts worker job and suppresses stale events', async t => {
  const dir = temporary(t);
  const journal = join(dir, 'ops.jsonl');
  const script = makeScript(dir, 'ws-worker.mjs', `
    import {appendFileSync} from 'node:fs';
    import {createInterface} from 'node:readline';
    const log = m => appendFileSync(${JSON.stringify(journal)}, JSON.stringify(m) + '\\n');
    for await (const line of createInterface({input: process.stdin})) {
      const m = JSON.parse(line);
      log(m);
      if (m.op === 'connect') {
        process.stdout.write(JSON.stringify({id: m.id, kind: 'open', text: ''}) + '\\n');
      } else if (m.op === 'abort') {
        process.stdout.write(JSON.stringify({id: m.id, kind: 'text', text: 'stale'}) + '\\n');
        process.stdout.write(JSON.stringify({id: m.id, kind: 'closed', status: 1000, text: ''}) + '\\n');
      }
    }
  `);
  const events = [];
  const network = createNetwork(script, undefined, err => { throw err; });
  t.after(() => network.close());
  network.globals.__unikitAttachEmitter((name, data) => events.push({name, data}));
  const ws = network.globals.__unikitModules.WebSocketModule;

  ws.connect('wss://example.com/socket', null, {}, 1);
  await waitFor(() => events.some(e => e.name === 'websocketOpen'), 2000, 'websocketOpen');

  // Exceeds 8 MiB single-line worker limit -> fails locally inside send()
  ws.send('a'.repeat(8 * 1024 * 1024 + 32), 1);
  await waitFor(() => events.some(e => e.name === 'websocketFailed'), 2000, 'websocketFailed');
  await waitFor(() => existsSync(journal) && readFileSync(journal, 'utf8').includes('"op":"abort"'), 2000, 'abort sent');
  await new Promise(r => setTimeout(r, 40));

  const ops = readFileSync(journal, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(ops.filter(o => o.op === 'abort').length, 1);
  assert.deepEqual(events.map(e => e.name), ['websocketOpen', 'websocketFailed']);

  // Invalid close codes in JS are also rejected with abort + websocketFailed (never defaulted to 1000)
  events.length = 0;
  ws.connect('wss://example.com/socket', null, {}, 2);
  await waitFor(() => events.some(e => e.name === 'websocketOpen'), 2000, 'second open');
  ws.close(NaN, '', 2);
  await waitFor(() => events.some(e => e.name === 'websocketFailed'), 2000, 'invalid close failed');
  const ops2 = readFileSync(journal, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(ops2.filter(o => o.op === 'close').length, 0);
  assert.equal(ops2.filter(o => o.op === 'abort').length, 2);
});

test('JS WebSocket close while CONNECTING sends abort, suppresses racing open, and emits websocketFailed', async t => {
  const dir = temporary(t);
  const journal = join(dir, 'connecting-ops.jsonl');
  const script = makeScript(dir, 'connecting-worker.mjs', `
    import {appendFileSync} from 'node:fs';
    import {createInterface} from 'node:readline';
    for await (const line of createInterface({input: process.stdin})) {
      const m = JSON.parse(line);
      appendFileSync(${JSON.stringify(journal)}, JSON.stringify(m) + '\\n');
      if (m.op === 'abort') {
        process.stdout.write(JSON.stringify({id: m.id, kind: 'open', text: 'late'}) + '\\n');
        process.stdout.write(JSON.stringify({id: m.id, kind: 'closed', status: 1000, text: ''}) + '\\n');
      }
    }
  `);
  const events = [];
  const network = createNetwork(script, undefined, err => { throw err; });
  t.after(() => network.close());
  network.globals.__unikitAttachEmitter((name, data) => events.push({name, data}));
  const ws = network.globals.__unikitModules.WebSocketModule;

  ws.connect('wss://example.com/slow', null, {}, 11);
  ws.close(1000, '', 11);
  await waitFor(() => events.some(e => e.name === 'websocketFailed'), 2000, 'websocketFailed');
  await waitFor(() => existsSync(journal) && readFileSync(journal, 'utf8').includes('"op":"abort"'), 2000, 'abort logged');
  await new Promise(r => setTimeout(r, 40));

  const ops = readFileSync(journal, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(ops.map(o => o.op), ['connect', 'abort']);
  assert.deepEqual(events.map(e => e.name), ['websocketFailed']);
  assert.equal(events[0].data.id, 11);
});

test('JS WebSocket close while CONNECTING aborts real handshake immediately', {skip: !hasNetworkBinary && 'unikit-network binary not built'}, async t => {
  const dir = temporary(t);
  const {server, upgraded, closedSockets} = createWsServer(t);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;

  const wrapper = makeWorkerWrapper(dir, 'net-ws.mjs', {UNIKIT_DESKTOP_WS_LOOPBACK_PORT: String(port)});
  const events = [];
  const network = createNetwork(wrapper, undefined, err => { throw err; });
  t.after(() => network.close());
  network.globals.__unikitAttachEmitter((name, data) => events.push({name, data}));
  const ws = network.globals.__unikitModules.WebSocketModule;

  const started = Date.now();
  ws.connect(`ws://127.0.0.1:${port}/hang`, null, {}, 7);
  await waitFor(() => upgraded.includes('/hang'), 3000, 'upgrade received');
  ws.close(1000, '', 7);

  await waitFor(() => events.some(e => e.name === 'websocketFailed'), 2000, 'websocketFailed');
  await waitFor(() => closedSockets.includes('/hang'), 2000, 'hanging socket closed');
  assert.ok(Date.now() - started < 4000, 'CONNECTING close should cancel immediately instead of waiting for IO timeout');
  assert.deepEqual(events.map(e => e.name), ['websocketFailed']);
  assert.equal(events[0].data.id, 7);
});

test('unikit-network never defaults invalid WebSocket close codes to 1000', {skip: !hasNetworkBinary && 'unikit-network binary not built'}, async t => {
  const {server, closeCodes, closedSockets} = createWsServer(t);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;

  const child = spawn(networkBinary, [], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: {...process.env, UNIKIT_DESKTOP_WS_LOOPBACK_PORT: String(port)},
  });
  t.after(async () => {
    child.stdin.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await once(child, 'close').catch(() => {});
  });

  const received = [];
  createInterface({input: child.stdout}).on('line', line => received.push(JSON.parse(line)));
  const send = obj => child.stdin.write(JSON.stringify(obj) + '\n');

  const invalidCases = [
    {id: 1, payload: {id: 1, op: 'close', body: ''}},
    {id: 2, payload: {id: 2, op: 'close', body: '', code: null}},
    {id: 3, payload: {id: 3, op: 'close', body: '', code: -1}},
    {id: 4, payload: {id: 4, op: 'close', body: '', code: 1000.5}},
    {id: 5, payload: {id: 5, op: 'close', body: '', code: '1000'}},
    {id: 6, payload: {id: 6, op: 'close', body: '', code: 1005}},
  ];

  for (const {id, payload} of invalidCases) {
    send({op: 'connect', id, url: `ws://127.0.0.1:${port}/bad-${id}`, headers: {}});
    await waitFor(() => received.some(e => e.id === id && e.kind === 'open'), 3000, `open ${id}`);
    send(payload);
    await waitFor(() => received.some(e => e.id === id && e.kind === 'error'), 3000, `error ${id}`);
    await waitFor(() => closedSockets.includes(`/bad-${id}`), 3000, `abort closed /bad-${id}`);
  }
  assert.equal(closeCodes.length, 0, `Invalid close codes must not emit Close frames: ${JSON.stringify(closeCodes)}`);

  // Valid close code still completes cleanly
  send({op: 'connect', id: 7, url: `ws://127.0.0.1:${port}/good`, headers: {}});
  await waitFor(() => received.some(e => e.id === 7 && e.kind === 'open'), 3000, 'open 7');
  send({id: 7, op: 'close', body: 'bye', code: 4000});
  const closed = await waitFor(() => received.find(e => e.id === 7 && e.kind === 'closed'), 3000, 'closed 7');
  assert.equal(closed.status, 4000);
  assert.equal(closed.text, 'bye');
  assert.deepEqual(closeCodes, [{url: '/good', code: 4000, reason: 'bye'}]);
});

test('worker stdin failure kills orphan worker and close() awaits child exit', async t => {
  const dir = temporary(t);
  const pidFile = join(dir, 'orphan.pid');
  const stdinBreakWorker = makeScript(dir, 'break-stdin.mjs', `
    import {closeSync, writeFileSync} from 'node:fs';
    closeSync(0);
    writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
    setInterval(() => {}, 1000);
  `);

  const events = [];
  const net1 = createNetwork(stdinBreakWorker, undefined, err => { throw err; });
  t.after(() => net1.close());
  net1.globals.__unikitAttachEmitter((name, data) => events.push({name, data}));

  const dl1 = net1.download('https://example.com/a', {});
  await waitFor(() => existsSync(pidFile), 2000, 'worker pid written');
  const orphanPid = Number(readFileSync(pidFile, 'utf8'));
  // Trigger a second write after fd 0 closed so EPIPE fires on child.stdin
  const dl2 = net1.download('https://example.com/b', {});
  assert.equal(await dl1, null);
  assert.equal(await dl2, null);
  await waitFor(() => {
    try { process.kill(orphanPid, 0); return false; } catch (e) { return e.code === 'ESRCH'; }
  }, 3000, 'orphan worker killed after stdin error');

  // Verify close() returns a Promise that waits for actual child exit
  const exitMarker = join(dir, 'exited');
  const slowPidFile = join(dir, 'slow.pid');
  const slowExitWorker = makeScript(dir, 'slow-exit.mjs', `
    import {writeFileSync} from 'node:fs';
    process.on('SIGTERM', () => {
      setTimeout(() => {
        writeFileSync(${JSON.stringify(exitMarker)}, 'done');
        process.exit(0);
      }, 120);
    });
    writeFileSync(${JSON.stringify(slowPidFile)}, String(process.pid));
    setInterval(() => {}, 1000);
  `);
  const net2 = createNetwork(slowExitWorker, undefined, err => { throw err; });
  const pending = net2.download('https://example.com/slow', {});
  await waitFor(() => existsSync(slowPidFile), 2000, 'slow worker started');
  const slowPid = Number(readFileSync(slowPidFile, 'utf8'));

  const closedPromise = net2.close();
  assert.equal(typeof closedPromise?.then, 'function');
  assert.equal(await pending, null);
  assert.equal(existsSync(exitMarker), false);
  await closedPromise;
  assert.equal(existsSync(exitMarker), true);
  assert.throws(() => process.kill(slowPid, 0), {code: 'ESRCH'});
  await net2.close();

  // Calling close() before spawning any worker also returns a resolved Promise
  const idle = createNetwork(slowExitWorker, undefined, err => { throw err; });
  await idle.close();
});

test('sendRequest cleans up job entry when callback throws and does not spawn worker on immediate abort', async t => {
  const dir = temporary(t);
  const spawned = join(dir, 'spawned');
  const worker = makeScript(dir, 'never-spawn.mjs', `
    import {writeFileSync} from 'node:fs';
    writeFileSync(${JSON.stringify(spawned)}, 'yes');
    process.exit(1);
  `);
  const events = [];
  const network = createNetwork(worker, undefined, err => { throw err; });
  t.after(() => network.close());
  network.globals.__unikitAttachEmitter((name, data) => events.push({name, data}));
  const net = network.globals.__unikitModules.Networking;

  const query = {
    url: 'https://example.com/',
    method: 'GET',
    data: {},
    headers: {},
    timeout: 1000,
    responseType: 'text',
    incrementalUpdates: false,
    withCredentials: false,
  };

  let thrownId;
  assert.throws(() => net.sendRequest(query, id => {
    thrownId = id;
    throw new Error('callback boom');
  }), /callback boom/);
  assert.equal(existsSync(spawned), false);

  net.sendRequest(query, id => net.abortRequest(id));
  assert.equal(existsSync(spawned), false);

  // Now spawn failing worker with a valid request and verify thrownId never receives a stale completion
  net.sendRequest(query, () => {});
  await waitFor(() => events.length >= 1, 2000, 'real request failed');
  await new Promise(r => setTimeout(r, 30));
  assert.equal(events.some(e => e.data[0] === thrownId), false);
});

test('images remove file and reclaim budget immediately on decode failure', async t => {
  const dir = temporary(t);
  const big = Buffer.alloc(12 * 1024 * 1024, 0x41);
  let redraws = 0;
  let shouldDecode = false;
  const images = createImages(
    dir,
    async () => big,
    async () => (shouldDecode ? [10, 10] : null),
    () => { redraws++; },
    err => { throw err; },
  );
  t.after(() => images.close());

  const imgNode = (tag, uri) => ({name: 'RCTImageView', tag, props: {source: [{uri}]}, children: []});

  // 4 consecutive mounted 12 MiB decode failures (48 MiB > 32 MiB budget)
  for (let i = 1; i <= 4; i++) {
    const uri = `https://example.com/corrupt-${i}.png`;
    const before = redraws;
    const waiting = images.prepare([imgNode(i, uri)]);
    assert.equal(waiting.has(i), true);
    await waitFor(() => redraws > before, 2000, `redraw ${i}`);
    // While STILL mounted, corrupt file must already be deleted from disk
    assert.deepEqual(readdirSync(dir), []);
  }

  // Subsequent valid 12 MiB image must succeed (budget was reclaimed)
  shouldDecode = true;
  const ok = await images.loader.getSize('https://example.com/valid.png');
  assert.deepEqual(ok, [10, 10]);
  assert.equal(readdirSync(dir).length, 1);

  // Measure throwing also deletes file and reclaims budget
  const dir2 = temporary(t);
  const throwingImages = createImages(
    dir2,
    async () => big,
    async () => { throw new Error('decoder crash'); },
    () => {},
    err => { throw err; },
  );
  t.after(() => throwingImages.close());
  await assert.rejects(() => throwingImages.loader.getSize('https://example.com/crash.png'));
  assert.deepEqual(readdirSync(dir2), []);
});

test('a grid of 70 remote images waits for all downloads without exceeding four active requests', async t => {
  let active = 0, peak = 0;
  const images = createImages(temporary(t), async () => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return png;
  }, async () => [1, 1], () => {}, assert.fail);
  t.after(() => images.close());
  const urls = Array.from({length: 70}, (_, i) => `https://example.com/${i}.png`);
  const grid = () => urls.map((uri, i) => ({name: 'RCTImageView', tag: i + 1, props: {source: [{uri}]}, children: []}));
  const first = grid();
  assert.equal(images.prepare(first).size, 70);
  assert.ok(first.every(node => node.props.source[0].uri === ''));
  await Promise.all(urls.map(uri => images.loader.getSize(uri)));
  assert.equal(peak, 4);
  const loaded = grid();
  assert.equal(images.prepare(loaded).size, 0);
  assert.ok(loaded.every(node => node.props.source[0].uri.startsWith('unikit-image:')));
});

test('images cancel mount-only downloads on unmount while preserving shared prefetch', async t => {
  const dir = temporary(t);
  const calls = [];
  const images = createImages(
    dir,
    (url, headers, signal) => new Promise(resolve => {
      const entry = {url, headers, signal, aborted: false, resolve};
      signal?.addEventListener('abort', () => {
        entry.aborted = true;
        resolve(null);
      }, {once: true});
      calls.push(entry);
    }),
    async () => [1, 1],
    () => {},
    err => { throw err; },
  );
  t.after(() => images.close());

  const imgNode = (tag, uri, headers) => ({name: 'RCTImageView', tag, props: {source: [{uri, headers}]}, children: []});

  // 1. Mount-only download cancelled on unmount
  images.prepare([imgNode(1, 'https://example.com/only-mount.png')]);
  await waitFor(() => calls.length === 1, 2000, 'mount download started');
  assert.equal(calls[0].aborted, false);
  images.prepare([]);
  assert.equal(calls[0].aborted, true);

  // Remounting after cancellation starts a fresh download and succeeds
  images.prepare([imgNode(2, 'https://example.com/only-mount.png')]);
  await waitFor(() => calls.length === 2, 2000, 'remount download started');
  calls[1].resolve(png);
  await waitFor(async () => (await images.loader.queryCache(['https://example.com/only-mount.png']))['https://example.com/only-mount.png'] === 'disk', 2000, 'cached after remount').catch(() => {});
  const size = await images.loader.getSize('https://example.com/only-mount.png');
  assert.deepEqual(size, [1, 1]);

  // 2. Shared prefetch started BEFORE mount survives unmount
  const sharedUrl = 'https://example.com/shared-a.png';
  const prefetched = images.loader.prefetchImage(sharedUrl);
  await waitFor(() => calls.length === 3, 2000, 'shared prefetch started');
  images.prepare([imgNode(3, sharedUrl)]);
  assert.equal(calls.length, 3, 'mount should reuse active prefetch download');
  images.prepare([]);
  assert.equal(calls[2].aborted, false, 'unmount must preserve shared prefetch');
  calls[2].resolve(png);
  assert.equal(await prefetched, true);
  assert.deepEqual(await images.loader.queryCache([sharedUrl]), {[sharedUrl]: 'disk'});

  // 3. Shared prefetch joined AFTER mount also survives unmount
  const sharedUrl2 = 'https://example.com/shared-b.png';
  images.prepare([imgNode(4, sharedUrl2)]);
  await waitFor(() => calls.length === 4, 2000, 'mount started first');
  const prefetched2 = images.loader.prefetchImage(sharedUrl2);
  assert.equal(calls.length, 4, 'prefetch should reuse active mount download');
  images.prepare([]);
  assert.equal(calls[3].aborted, false, 'unmount must preserve download once prefetch joined');
  calls[3].resolve(png);
  assert.equal(await prefetched2, true);

  // 4. Queued mount-only download (5th when 4 active) cancelled before starting
  const dir2 = temporary(t);
  const activeCalls = [];
  const queuedImages = createImages(
    dir2,
    (url, _headers, signal) => new Promise(resolve => {
      const rec = {url, resolve};
      signal?.addEventListener('abort', () => resolve(null), {once: true});
      activeCalls.push(rec);
    }),
    async () => [1, 1],
    () => {},
    err => { throw err; },
  );
  t.after(() => queuedImages.close());
  const nodes = Array.from({length: 5}, (_, i) => imgNode(i + 1, `https://example.com/q-${i}.png`));
  queuedImages.prepare(nodes);
  await waitFor(() => activeCalls.length === 4, 2000, '4 active downloads');
  // Unmount the 5th (still queued) image
  queuedImages.prepare(nodes.slice(0, 4));
  // Finish the first 4 downloads -> 5th must never be started
  for (const rec of activeCalls) rec.resolve(png);
  await new Promise(r => setTimeout(r, 40));
  assert.equal(activeCalls.length, 4);
  assert.equal(activeCalls.some(r => r.url.endsWith('/q-4.png')), false);
});

test('image header keys are case-insensitive and reject case-insensitive duplicates', async t => {
  const dir = temporary(t);
  const downloads = [];
  const images = createImages(
    dir,
    async (url, headers) => {
      downloads.push({url, headers: {...headers}});
      return png;
    },
    async () => [1, 1],
    () => {},
    err => { throw err; },
  );
  t.after(() => images.close());

  const url = 'https://example.com/header-case.png';
  const measured = await images.loader.getSizeWithHeaders(url, {'X-Probe': 'yes', 'Accept-Language': 'ko'});
  assert.deepEqual(measured, {width: 1, height: 1});

  // Same URL with differently cased header keys hits cache (no second download)
  const measured2 = await images.loader.getSizeWithHeaders(url, {'accept-language': 'ko', 'x-probe': 'yes'});
  assert.deepEqual(measured2, {width: 1, height: 1});
  assert.equal(downloads.length, 1);
  assert.deepEqual(downloads[0].headers, {'x-probe': 'yes', 'accept-language': 'ko'});

  // Duplicate case-insensitive header keys are rejected
  await assert.rejects(() => images.loader.getSizeWithHeaders('https://example.com/dup.png', {'X-Dup': '1', 'x-dup': '2'}));
});

test('unikit-network preserves multipart mixed-case headers, unmount abort, and HTTPS security policy', {skip: !hasNetworkBinary && 'unikit-network binary not built'}, async t => {
  const dir = temporary(t);
  // End-to-end with real unikit-network: multipart mixed-case headers, unmount HTTP abort, and HTTPS policy
  const seenUrls = [];
  const abortedUrls = [];
  let multipartBody = '';
  const server = createServer(async (req, res) => {
    seenUrls.push(req.url);
    if (req.url === '/slow-image') {
      res.on('close', () => abortedUrls.push(req.url));
      res.writeHead(200, {'content-type': 'image/png'});
      res.flushHeaders();
      return;
    }
    if (req.url === '/multipart') {
      multipartBody = await new Response(req).text();
      res.writeHead(200, {'Content-Type': 'text/plain'}).end('ok');
      return;
    }
    res.writeHead(200).end('ok');
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;

  // A. Loopback HTTP allowed when port env is set; multipart mixed-case part headers succeed;
  //    Authorization over cleartext HTTP is still blocked; unmount aborts /slow-image.
  const allowedWrapper = makeWorkerWrapper(dir, 'net-http.mjs', {UNIKIT_DESKTOP_XHR_LOOPBACK_PORT: String(port)});
  const events = [];
  const netAllowed = createNetwork(allowedWrapper, undefined, err => { throw err; });
  t.after(() => netAllowed.close());
  netAllowed.globals.__unikitAttachEmitter((name, data) => events.push({name, data}));
  const networking = netAllowed.globals.__unikitModules.Networking;

  let formId;
  networking.sendRequest({
    url: `http://127.0.0.1:${port}/multipart`,
    method: 'POST',
    headers: {'X-Test': 'case'},
    data: {
      formData: [{
        fieldName: 'greeting',
        headers: {'Content-Disposition': 'form-data; name="greeting"', 'Content-Type': 'text/plain'},
        string: 'hello',
      }],
    },
    timeout: 5000,
    responseType: 'text',
    incrementalUpdates: false,
    withCredentials: false,
  }, id => { formId = id; });
  const done = await waitFor(() => events.find(e => e.name === 'didCompleteNetworkResponse' && e.data[0] === formId), 3000, 'multipart complete');
  assert.equal(done.data[1], null);
  assert.match(multipartBody, /Content-Disposition: form-data; name="greeting"/);
  assert.match(multipartBody, /Content-Type: text\/plain/);
  assert.match(multipartBody, /hello/);

  // Authorization over cleartext HTTP must remain blocked
  let authId;
  networking.sendRequest({
    url: `http://127.0.0.1:${port}/auth-blocked`,
    method: 'GET',
    headers: {Authorization: 'Bearer secret'},
    data: {},
    timeout: 5000,
    responseType: 'text',
    incrementalUpdates: false,
    withCredentials: false,
  }, id => { authId = id; });
  const authDone = await waitFor(() => events.find(e => e.name === 'didCompleteNetworkResponse' && e.data[0] === authId), 3000, 'auth blocked');
  assert.notEqual(authDone.data[1], null);
  assert.equal(seenUrls.includes('/auth-blocked'), false);

  // Unmounting mounted image aborts the real HTTP request in unikit-network
  const imgDir = temporary(t);
  const liveImages = createImages(imgDir, netAllowed.download, async () => [1, 1], () => {}, err => { throw err; });
  t.after(() => liveImages.close());
  liveImages.prepare([{name: 'RCTImageView', tag: 1, props: {source: [{uri: `http://127.0.0.1:${port}/slow-image`}]}, children: []}]);
  await waitFor(() => seenUrls.includes('/slow-image'), 3000, 'slow image requested');
  liveImages.prepare([]);
  await waitFor(() => abortedUrls.includes('/slow-image'), 3000, 'slow image aborted on unmount');

  // B. Without loopback port env, cleartext HTTP and WS are denied without touching server
  const strictWrapper = makeWorkerWrapper(dir, 'net-strict.mjs', {
    UNIKIT_DESKTOP_XHR_LOOPBACK_PORT: '',
    UNIKIT_DESKTOP_WS_LOOPBACK_PORT: '',
  });
  const strictEvents = [];
  const netStrict = createNetwork(strictWrapper, undefined, err => { throw err; });
  t.after(() => netStrict.close());
  netStrict.globals.__unikitAttachEmitter((name, data) => strictEvents.push({name, data}));

  let deniedHttpId;
  netStrict.globals.__unikitModules.Networking.sendRequest({
    url: `http://127.0.0.1:${port}/denied-http`,
    method: 'GET',
    headers: {},
    data: {},
    timeout: 5000,
    responseType: 'text',
    incrementalUpdates: false,
    withCredentials: false,
  }, id => { deniedHttpId = id; });
  const deniedDone = await waitFor(() => strictEvents.find(e => e.name === 'didCompleteNetworkResponse' && e.data[0] === deniedHttpId), 3000, 'cleartext http denied');
  assert.notEqual(deniedDone.data[1], null);

  netStrict.globals.__unikitModules.WebSocketModule.connect(`ws://127.0.0.1:${port}/denied-ws`, null, {}, 99);
  await waitFor(() => strictEvents.some(e => e.name === 'websocketFailed' && e.data.id === 99), 3000, 'cleartext ws denied');
  assert.equal(seenUrls.includes('/denied-http'), false);
  assert.equal(seenUrls.includes('/denied-ws'), false);
});
