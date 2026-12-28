import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { closeSync, constants, fstatSync, mkdirSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appFonts, assetResponse, launchWindows, metroConfig, stageAssets } from './runtime.mjs';

const entry = fileURLToPath(new URL('./metro-entry.cjs', import.meta.url));

function reloadSize(bundle) {
  let fd;
  try {
    fd = openSync(`${bundle}.reload`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (info.isFile() && info.size >= 3 && info.size <= 11) {
      const bytes = Buffer.alloc(info.size);
      const count = readSync(fd, bytes);
      const size = bytes.toString('utf8');
      if (count === info.size && /^[1-9]\d{0,4}x[1-9]\d{0,4}$/.test(size)) return size;
    }
    throw new Error('Invalid Metro reload request');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export async function dev(p, host, scheme, inspect = false) {
  const { metro, config } = await metroConfig(p);
  const require = createRequire(join(p.root, 'package.json'));
  const rn = require.resolve('react-native/package.json');
  const client = createRequire(rn).resolve('metro-runtime/modules/HMRClient');
  const adapter = fileURLToPath(new URL('./metro/loadBundle.js', import.meta.url));
  const setup = join(dirname(rn), 'Libraries/Core/setUpDeveloperTools.js');
  const resolve = config.resolver.resolveRequest;
  config.watchFolders = [...config.watchFolders, dirname(adapter)];
  config.resolver.resolveRequest = (context, name, platform) => {
    if (context.originModulePath === setup && name === './Devtools/loadBundleFromServer') {
      return { type: 'sourceFile', filePath: adapter };
    }
    return (resolve ?? context.resolveRequest)(context, name, platform);
  };
  mkdirSync(p.cache, { recursive: true, mode: 0o700 });
  mkdirSync(p.data, { recursive: true, mode: 0o700 });
  const token = randomUUID();
  const api = await metro.createConnectMiddleware(config, { watch: true });
  const upgrades = new EventEmitter();
  const sockets = new Set();
  const server = createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) return res.writeHead(403).end();
    try {
      if (req.url.split('?')[0].endsWith('.assets')) assetResponse(res, appFonts(p.root));
    } catch (error) {
      return res.writeHead(500).end(error.message);
    }
    api.middleware(req, res, error => res.writeHead(error ? 500 : 404).end(error?.message));
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  api.attachHmrServer(upgrades);
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== `/hot?key=${token}`) return socket.destroy();
    req.url = '/hot';
    upgrades.emit('upgrade', req, socket, head);
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    const url = type => `${origin}/${p.entry.split('/').map(encodeURIComponent).join('/')}.${type}?platform=ios&dev=true&minify=false&lazy=false`;
    const get = async (type, signal) => {
      const response = await fetch(url(type), { redirect: 'error', signal, headers: { authorization: `Bearer ${token}` } });
      if (!response.ok) throw new Error(`Metro ${response.status}: ${(await response.text()).slice(0, 3000)}`);
      return response;
    };
    console.log(`Metro: ${url('bundle')}`);
    await launchWindows(p, host, scheme, async (start, signal) => {
      let size;
      while (!signal.aborted) {
        const dir = mkdtempSync(join(p.cache, 'dev-'));
        try {
          const bundle = join(dir, 'app.bundle.js');
          writeFileSync(bundle, await (await get('bundle', signal)).text());
          const assets = await (await get('assets', signal)).json();
          stageAssets(dir, assets);
          writeFileSync(`${bundle}.assets`, JSON.stringify(assets));
          await start(['--no-env-file', entry], {
            FB_BUNDLE_PATH: bundle, FB_METRO_ENTRY: '1', ...(size && { FB_RELOAD_SIZE: size }),
            FB_METRO_URL: url('bundle'), FB_METRO_CLIENT: client, FB_METRO_KEY: token,
            ...(inspect && { FB_INSPECT: '1' }),
          });
          size = reloadSize(bundle);
          if (size === undefined) break;
          console.log('Reloading Metro bundle (state reset)');
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    });
  } finally {
    server.close();
    for (const socket of sockets) socket.destroy();
    await api.end();
  }
}
