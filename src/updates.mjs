import {createHash, createPublicKey, randomUUID, verify} from 'node:crypto';
import {linkSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

const limit = 32 * 1024 * 1024;

export function supportDirectory(id) {
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(id)) throw new Error('Invalid UniKit bundle ID');
  return join(homedir(), 'Library', 'Application Support', id);
}

export function updateKey(pem) {
  if (!pem.trimStart().startsWith('-----BEGIN PUBLIC KEY-----')) throw new Error('Expected a public PEM key');
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected an Ed25519 update key');
  return key.export({format: 'pem', type: 'spki'}).toString();
}

export function signingData(runtime, version, bundle) {
  const hash = createHash('sha256').update(bundle).digest('hex');
  return Buffer.from(JSON.stringify(['unikit-js-v1', runtime, version, hash]));
}

function decode(config, bytes) {
  if (!config.publicKey || bytes.length > limit) throw new Error('Updates disabled or oversized');
  const {version, bundle, signature} = JSON.parse(bytes.toString('utf8'));
  if (!Number.isSafeInteger(version) || version < 1 || typeof bundle !== 'string' || !bundle || bundle.includes('\0') ||
      typeof signature !== 'string' || !verify(null, signingData(config.runtime, version, bundle), config.publicKey, Buffer.from(signature, 'base64'))) {
    throw new Error('Invalid UniKit update signature or incompatible build');
  }
  return {bundle, version};
}

function read(path) {
  const file = lstatSync(path, {throwIfNoEntry: false});
  if (!file) return null;
  if (!file.isFile() || file.size > limit) throw new Error('Invalid update file');
  return readFileSync(path);
}

async function download(source) {
  if (!/^https:\/\//i.test(source)) {
    if (/^\w+:/.test(source)) throw new Error('Updates require HTTPS or a local file');
    const data = read(source);
    if (!data) throw new Error('Missing update file');
    return data;
  }
  const response = await fetch(source, {redirect: 'error', signal: AbortSignal.timeout(15000)});
  if (response.status !== 200 || !response.body) throw new Error(`Update HTTP ${response.status}`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error('Update exceeds 32 MiB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function updates(config, root = supportDirectory(config.id)) {
  if (!config.publicKey || !/^[a-f0-9]{64}$/.test(config.runtime)) throw new Error('Build with --update-key first');
  const dir = join(root, 'updates', config.runtime);
  const pending = join(dir, 'pending.json');
  const active = join(dir, 'active.json');
  function current() {
    const bytes = read(active);
    return bytes && decode(config, bytes);
  }
  function publish(bytes, trial) {
    mkdirSync(dir, {recursive: true, mode: 0o700});
    const temp = join(dir, randomUUID());
    writeFileSync(temp, bytes, {flag: 'wx', mode: 0o600});
    try {
      if (trial) linkSync(temp, pending);
      else renameSync(temp, active);
    } finally {
      if (lstatSync(temp, {throwIfNoEntry: false})) unlinkSync(temp);
    }
  }
  return {
    async stage(source) {
      const bytes = await download(source);
      const next = decode(config, bytes);
      if (next.version <= (current()?.version ?? 0)) throw new Error('Update must be newer than the installed version');
      publish(bytes, true);
    },
    select() {
      const previous = current();
      const trial = join(dir, randomUUID());
      try { renameSync(pending, trial); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return previous;
      }
      try {
        const bytes = read(trial);
        const next = decode(config, bytes);
        if (next.version <= (previous?.version ?? 0)) return previous;
        return {...next, confirm() {
          if (next.version > (current()?.version ?? 0)) publish(bytes, false);
        }};
      } finally { unlinkSync(trial); }
    },
  };
}
