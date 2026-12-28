import {createHash, createPublicKey, randomUUID, sign, verify} from 'node:crypto';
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

const hbcMagic = Buffer.from('c61fbc03c103191f', 'hex');
const hbcHeader = 48;
const hbcOffset = hbcHeader + 64;

function hbcSigningData(bytes) {
  const hash = createHash('sha256').update(bytes.subarray(hbcOffset)).digest();
  return Buffer.concat([bytes.subarray(0, hbcHeader), hash]);
}

export function signHermesUpdate(config, version, bundle, privateKey) {
  if (config.format !== 'UKHBC001' || !config.publicKey) throw new Error('Build Hermes with --update-key first');
  if (!Number.isSafeInteger(version) || version < 1) throw new Error('Expected a positive update version');
  if (bundle.length > limit - hbcOffset) throw new Error('Update exceeds 32 MiB');
  const bytes = Buffer.alloc(hbcOffset + bundle.length);
  bytes.write(config.format);
  bytes.writeBigUInt64LE(BigInt(version), 8);
  bytes.write(config.runtime, 16, 32, 'hex');
  bundle.copy(bytes, hbcOffset);
  sign(null, hbcSigningData(bytes), privateKey).copy(bytes, hbcHeader);
  decode(config, bytes);
  return bytes;
}

function decode(config, bytes) {
  if (!config.publicKey || bytes.length > limit) throw new Error('Updates disabled or oversized');
  if (config.format === 'UKHBC001') {
    const bundle = bytes.subarray(hbcOffset);
    if (bundle.length < 128 || !bytes.subarray(0, 8).equals(Buffer.from(config.format)) ||
        bytes.subarray(16, 48).toString('hex') !== config.runtime ||
        !verify(null, hbcSigningData(bytes), config.publicKey, bytes.subarray(hbcHeader, hbcOffset))) {
      throw new Error('Invalid UniKit update signature or incompatible build');
    }
    const version = Number(bytes.readBigUInt64LE(8));
    if (!Number.isSafeInteger(version) || version < 1 || !bundle.subarray(0, 8).equals(hbcMagic) ||
        bundle.readUInt32LE(8) !== 99 || bundle.readUInt32LE(32) !== bundle.length) throw new Error('Invalid Hermes update');
    return {bundle, version};
  }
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
  const ext = config.format === 'UKHBC001' ? 'ukhbc' : 'json';
  const pending = join(dir, `pending.${ext}`);
  const active = join(dir, `active.${ext}`);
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
