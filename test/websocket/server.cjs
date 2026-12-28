'use strict';

const {appendFileSync} = require('node:fs');
const {createServer} = require('node:http');
const {createRequire} = require('node:module');

const [project, journal] = process.argv.slice(2);
let WebSocketServer;
try {
  const load = createRequire(`${project}/package.json`);
  if (load('ws/package.json').version !== '7.5.16') process.exit(3);
  ({Server: WebSocketServer} = load('ws'));
} catch {
  process.stderr.write('pinned ws library is not installed in the fixture project\n');
  process.exit(3);
}

const QUERY = 'fixture=privateMarker';
const NAMES = ['hello', 'a', 'b', 'duplex', 'proto', 'text', 'bytes', 'views', 'bye', 'plain', 'pending'];
const OFFERED = ['fixture.two', 'fixture.one'];
const CHOSEN = 'fixture.one';
const SERVER = '서버 종료 😀';
const LEAVING = {
  hello: [4000, '클라이언트 종료 😀'], a: [4000, '알파 종료'], bye: [4321, '안녕히 가세요 😀'],
  b: [1000, ''], duplex: [1000, ''], text: [1000, ''], bytes: [1000, ''], views: [1000, ''], plain: [1000, ''],
};
const GLYPHS = Array.from('가나다라마바사😀아자차카타파하힣ＡＢａｂ12漢字🙂');
const text = count => Array.from({length: count}, (_, i) => GLYPHS[(i * 7 + 3) % GLYPHS.length]).join('');
const bytes = count => {
  const out = new Uint8Array(count);
  let state = count;
  for (let i = 0; i < count; i++) {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    out[i] = state >>> 23;
  }
  return out;
};
const PUSHES = {
  text: [[text(9)], [text(60)], [text(24000)], [text(70), text(40), text(9)]],
  bytes: [[bytes(5)], [bytes(130)], [bytes(70000)], [bytes(40), bytes(30)]],
};
const links = new Map();
let serial = 0;

const record = event => appendFileSync(journal, `${JSON.stringify(event)}\n`);
const problem = (link, name) => record({op: 'problem', role: link.role, name});

function accounting(server, role) {
  server.on('connection', socket => {
    const link = {id: ++serial, role, name: null, wire: 0, upgraded: false, released: false, held: []};
    links.set(socket, link);
    record({op: 'link', id: link.id, role});
    socket.prependListener('data', chunk => {
      if (!link.upgraded) link.wire += chunk.length;
    });
    socket.on('close', () => {
      links.delete(socket);
      record({op: 'down', id: link.id, role, wire: link.wire});
    });
  });
}

function decoy() {
  const server = createServer((request, response) => {
    record({op: 'other', role: 'other', name: 'http'});
    response.writeHead(400).end();
  });
  accounting(server, 'other');
  server.on('upgrade', (request, socket) => {
    const path = request.url.slice(1).split('?')[0];
    record({op: 'other', role: 'other', name: NAMES.includes(path) ? path : 'unexpected'});
    socket.destroy();
  });
  return server;
}

function serve(ws, link) {
  const pushes = PUSHES[link.name] || [];
  const leaving = LEAVING[link.name];
  const expected = pushes.map(message => typeof message[0] === 'string' ? message.join('') : Buffer.concat(message.map(part => Buffer.from(part))));
  const frames = pushes.flatMap(message => message.map((piece, index) => [piece, index === message.length - 1]));
  let echoed = 0, pings = 0, pongs = 0;
  if (link.name === 'duplex') {
    ws.on('ping', () => pings++);
    ws.on('pong', data => {
      if (data.toString() !== 'pulse') problem(link, 'pong payload');
      pongs++;
    });
  }
  link.release = () => {
    link.released = true;
    for (const [data, binary] of link.held.splice(0)) ws.send(data, {binary});
  };
  ws.on('error', () => problem(link, 'frame'));
  ws.on('message', data => {
    const binary = typeof data !== 'string';
    if (link.name === 'duplex' && data === 'begin') {
      for (let i = 0; i < 5; i++) ws.send(`push-${i}`);
      ws.ping('pulse');
      return;
    }
    if (link.name === 'duplex' && data === 'resume') {
      ws.send(pongs === 1 ? 'pong' : 'late');
      return;
    }
    if (expected.length) {
      const want = expected[echoed++];
      if (want === undefined || (typeof want === 'string' ? data !== want : !binary || Buffer.compare(data, want) !== 0)) problem(link, 'echo');
      return;
    }
    if (link.name === 'b' && data === 'release') {
      const first = Array.from(links.values()).find(other => other.name === 'a');
      if (!first || first.released) problem(link, 'order');
      else first.release();
      return;
    }
    if (link.name === 'a' && !link.released) link.held.push([data, binary]);
    else ws.send(data, {binary});
    if (link.name === 'proto') ws.close(4001, SERVER);
  });
  ws.on('close', (code, reason) => {
    if (echoed !== expected.length) problem(link, 'missing echo');
    if (link.name === 'duplex' && (pings !== 1 || pongs !== 1)) problem(link, 'control frames');
    if (link.name === 'proto' ? code !== 4001 || reason.toString() !== SERVER : leaving && (code !== leaving[0] || reason.toString() !== leaving[1])) problem(link, 'close');
    record({op: 'closed', id: link.id, role: link.role});
  });
  for (const [piece, fin] of frames) ws.send(piece, {binary: typeof piece !== 'string', fin});
}

function loopback() {
  const server = createServer((request, response) => {
    record({op: 'problem', role: 'loop', name: 'plain HTTP request'});
    response.writeHead(400).end();
  });
  accounting(server, 'loop');
  const sockets = new WebSocketServer({
    noServer: true,
    handleProtocols: (offered, request) => {
      const link = links.get(request.socket);
      if (link.name !== 'proto' || JSON.stringify(offered) !== JSON.stringify(OFFERED)) problem(link, 'protocols');
      return offered.includes(CHOSEN) ? CHOSEN : false;
    },
  });
  server.on('upgrade', (request, socket, head) => {
    const link = links.get(socket);
    const [path, query] = request.url.slice(1).split('?');
    link.name = NAMES.includes(path) ? path : 'unexpected';
    link.upgraded = true;
    record({op: 'serve', id: link.id, role: 'loop', name: link.name});
    if (link.name === 'unexpected') return socket.destroy();
    if (query !== QUERY || request.headers.host !== `127.0.0.1:${server.address().port}`) problem(link, 'request line or Host');
    if (['cookie', 'authorization', 'proxy-authorization'].some(name => name in request.headers)) problem(link, 'unexpected credentials');
    sockets.handleUpgrade(request, socket, head, ws => serve(ws, link));
  });
  return server;
}

const loop = loopback();
const other = decoy();
for (const server of [loop, other]) {
  server.on('error', () => {
    process.stderr.write('fixture server could not listen\n');
    process.exit(4);
  });
}
Promise.all([loop, other].map(server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve)))).then(() => {
  process.stdout.write(`${JSON.stringify({loop: loop.address().port, other: other.address().port})}\n`);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    for (const socket of links.keys()) socket.destroy();
    loop.close();
    other.close();
    process.exit(0);
  });
}
