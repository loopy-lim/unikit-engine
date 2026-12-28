import assert from 'node:assert/strict';
import {generateKeyPairSync, sign} from 'node:crypto';
import {mkdtempSync, rmSync, truncateSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {signHermesUpdate, signingData, updates} from '../src/updates.mjs';

const {publicKey, privateKey} = generateKeyPairSync('ed25519');
const config = {runtime: 'ab'.repeat(32), publicKey, format: 'UKHBC001'};
const header = Buffer.alloc(128);
header.write('c61fbc03c103191f', 'hex');
header.writeUInt32LE(99, 8);
header.writeUInt32LE(header.length, 32);

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'unikit-update-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const file = join(root, 'update');
  return {file, client: updates(config, root)};
}

test('Hermes binds the version, target and binary payload to the public key', async t => {
  const {file, client} = fixture(t);
  const bytes = signHermesUpdate(config, 1, header, privateKey);
  for (const at of [0, 8, 16, 48, 112, bytes.length - 1]) {
    const altered = Buffer.from(bytes);
    altered[at] ^= 2;
    writeFileSync(file, altered);
    await assert.rejects(client.stage(file), /signature or incompatible build/);
  }
  assert.throws(() => signHermesUpdate(config, 1, header, generateKeyPairSync('ed25519').privateKey), /signature/);
  for (const version of [0, -1, 1.5, 2 ** 53]) {
    assert.throws(() => signHermesUpdate(config, version, header, privateKey), /version/);
  }
  writeFileSync(file, bytes);
  await client.stage(file);
  client.select().confirm();
  assert.deepEqual(client.select().bundle, header);
  await assert.rejects(client.stage(file), /must be newer/);
});

test('Hermes rejects JS envelopes, truncated HBC, oversized files and HTTP', async t => {
  const {file, client} = fixture(t);
  const bundle = 'console.log("unrelated");';
  const signature = sign(null, signingData(config.runtime, 1, bundle), privateKey).toString('base64');
  writeFileSync(file, JSON.stringify({version: 1, bundle, signature}));
  await assert.rejects(client.stage(file), /incompatible build/);
  const invalid = Buffer.from(header);
  invalid.writeUInt32LE(512, 32);
  assert.throws(() => signHermesUpdate(config, 1, invalid, privateKey), /Invalid Hermes update/);
  truncateSync(file, 32 * 1024 * 1024 + 1);
  await assert.rejects(client.stage(file), /Invalid update file/);
  await assert.rejects(client.stage('http://example.org/update'), /require HTTPS/);
  assert.equal(client.select(), null);
});
