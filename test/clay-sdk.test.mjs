import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { CLAY_CACHE_PATCH, CLAY_COMMIT, CLAY_DIR, CLAY_FONTCONFIG, CLAY_PATCH, CLAY_PLATFORMS, CLAY_RELEASE, clayHost, claySDK, extractZip, installBuiltClaySDK, installClaySDK, stageClaySDK } from '../src/clay-sdk.mjs';
import { sourceTarget } from '../src/clay-source.mjs';

const cli = fileURLToPath(new URL('../src/clay-sdk.mjs', import.meta.url));
const platforms = Object.keys(CLAY_PLATFORMS);
const hostTest = platforms.includes(`${process.platform}-${process.arch}`) ? test : test.skip;
const other = platform => platforms.find(key => key !== platform);
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'unikit-clay-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function walk(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name), directory = entry.isDirectory() && !entry.isSymbolicLink();
    return [{ name: relative(base, path).replaceAll('\\', '/'), directory }, ...(directory ? walk(path, base) : [])];
  });
}
const files = (dir, base = dir) => walk(dir, base).filter(entry => !entry.directory).map(entry => entry.name).sort();
const dirs = (dir, base = dir) => walk(dir, base).filter(entry => entry.directory).map(entry => entry.name).sort();

const table = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(data) {
  let crc = -1;
  for (const byte of data) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function zip(entries) {
  const local = [], directory = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name), method = entry.method ?? 8;
    const raw = method === 8 ? deflateRawSync(entry.data) : entry.data;
    const crc = entry.crc ?? crc32(entry.data), flags = entry.flags ?? 0, mode = ((entry.mode ?? 0o100644) << 16) >>> 0;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(flags, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(raw.length, 18);
    header.writeUInt32LE(entry.data.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, raw);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(0x031e, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(raw.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(mode, 38);
    central.writeUInt32LE(offset, 42);
    directory.push(central, name);
    offset += 30 + name.length + raw.length;
  }
  const records = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(records.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, records, end]);
}

const elf = () => {
  const b = Buffer.alloc(64);
  b.write('\x7fELF');
  b[4] = 2;
  b[5] = 1;
  b.writeUInt16LE(3, 16);
  b.writeUInt16LE(62, 18);
  return b;
};
const macho = arch => {
  const b = Buffer.alloc(64);
  b.writeUInt32LE(0xfeedfacf);
  b.writeUInt32LE(arch === 'arm64' ? 0x0100000c : 0x01000007, 4);
  b.writeUInt32LE(6, 12);
  return b;
};
const pe = () => {
  const b = Buffer.alloc(128);
  b.write('MZ');
  b.writeUInt32LE(64, 0x3c);
  b.write('PE\0\0', 64);
  b.writeUInt16LE(0x8664, 68);
  b.writeUInt16LE(0x2000, 86);
  return b;
};
const binary = platform => {
  const [system, arch] = platform.split('-');
  return system === 'darwin' ? macho(arch) : system === 'linux' ? elf() : pe();
};
const manifest = platform => {
  const { asset, sha256, size } = CLAY_PLATFORMS[platform];
  return JSON.stringify({ release: CLAY_RELEASE, platform, asset, sha256, size }) + '\n';
};

function fakeSDK(dir, platform, library) {
  const spec = CLAY_PLATFORMS[platform];
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'sdk.zip');
  writeFileSync(file, zip([spec.library, spec.icu, ...spec.core].map(name => ({ name, data: name === spec.library ? library ?? binary(platform) : Buffer.from(name) }))));
  rmSync(join(dir, 'clay-sdk'), {recursive: true, force: true});
  extractZip(file, join(dir, 'clay-sdk'));
  writeFileSync(join(dir, 'clay-sdk', 'clay-sdk.json'), manifest(platform));
  rmSync(file);
}

function asset(platform) {
  const { asset, size } = CLAY_PLATFORMS[platform];
  const network = !!process.env.UNIKIT_CLAY_SDK_NETWORK;
  const local = [`.build/clay-platform/${asset}`, `.build/clay-sdk/${platform === 'darwin-arm64' ? 'mac.zip' : asset}`]
    .map(path => fileURLToPath(new URL(`../${path}`, import.meta.url)))
    .find(path => statSync(path, { throwIfNoEntry: false })?.size === size);
  if (!local && !network) return null;
  const bytes = local && readFileSync(local);
  return { local, fetch: network ? globalThis.fetch : async () => new Response(bytes, { headers: { 'content-length': String(bytes.length) } }) };
}

function exports(library, system) {
  const commands = system === 'darwin' ? [['nm', '-gU']] : system === 'linux' ? [['objdump', '-T'], ['nm', '-D']] : [['objdump', '-p']];
  for (const [command, ...args] of commands) {
    try {
      return execFileSync(command, [...args, library], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return null;
}

test('source targets use the official desktop package and headless renderer for the selected CPU', () => {
  for (const platform of platforms) {
    const {target, asset, args} = sourceTarget(platform);
    assert.equal(asset, CLAY_PLATFORMS[platform].asset);
    assert.ok(target.endsWith(':package_sdk'));
    for (const key of ['skia_use_fontconfig', 'flutter_use_fontconfig']) {
      assert.equal(args.includes(`${key} = true`), platform === 'linux-x64');
    }
    assert.ok(args.includes(`target_cpu = "${platform.split('-')[1]}"`));
    for (const key of ['is_headless', 'enable_clay', 'enable_napi_binding']) assert.ok(args.includes(`${key} = true`));
  }
  assert.throws(() => sourceTarget('android-arm64'), /Unsupported Clay source platform/);
});

hostTest('local builds require the pinned patch and verify before replacing the active SDK', async t => {
  const dir = temporary(t), platform = clayHost(), spec = CLAY_PLATFORMS[platform];
  const file = join(dir, 'built.zip');
  const patch = fileURLToPath(new URL('../runtime/rust/clay/shutdown.patch', import.meta.url));
  fakeSDK(dir, platform);
  writeFileSync(file, zip([spec.library, spec.icu, ...spec.core].map(name => ({name, data: name === spec.library ? binary(platform) : Buffer.from(name)}))));
  assert.throws(() => installBuiltClaySDK(file, file, {dir}), /Unexpected Clay shutdown patch/);
  assert.throws(() => installBuiltClaySDK(file, patch, {dir, verify(staged) {
    assert.equal(claySDK(staged).source, CLAY_COMMIT);
    assert.equal(claySDK(dir).source, undefined);
    throw new Error('shutdown warning');
  }}), /shutdown warning/);
  assert.equal(claySDK(dir).source, undefined);
  const cachePatch = fileURLToPath(new URL('../runtime/rust/clay/no-bts-cache.patch', import.meta.url));
  assert.throws(() => installBuiltClaySDK(file, patch, {dir, cachePatch: file}), /Unexpected Clay cache patch/);
  assert.equal(installBuiltClaySDK(file, patch, {dir}).cachePatch, undefined);
  const built = installBuiltClaySDK(file, patch, {dir, cachePatch});
  assert.equal(built.source, CLAY_COMMIT);
  assert.equal(built.patch, CLAY_PATCH);
  assert.notEqual(built.sha256, spec.sha256);
  const copied = stageClaySDK(dir, join(dir, 'moved'));
  assert.equal(copied.sha256, built.sha256);
  assert.equal(copied.cachePatch, CLAY_CACHE_PATCH);
  const cacheFile = join(copied.dir, 'no-bts-cache.patch');
  writeFileSync(cacheFile, 'changed');
  assert.throws(() => claySDK(join(dir, 'moved')), /Invalid locally built Clay SDK file: no-bts-cache.patch/);
  writeFileSync(cacheFile, readFileSync(cachePatch));
  assert.ok(readFileSync(join(copied.dir, 'UNIKIT-CHANGES'), 'utf8').includes(CLAY_COMMIT));
  const options = {dir, fetch: assert.fail};
  assert.equal((await installClaySDK(options)).source, CLAY_COMMIT);
  if (platform === 'linux-x64') {
    assert.equal(copied.fontconfig, CLAY_FONTCONFIG);
    const manifest = join(copied.dir, 'clay-sdk.json');
    const valid = readFileSync(manifest);
    writeFileSync(manifest, JSON.stringify({...JSON.parse(valid), fontconfig: undefined}));
    assert.throws(() => claySDK(join(dir, 'moved')), /Fontconfig.*--rebuild/);
    writeFileSync(manifest, valid);
    const definition = join(copied.dir, 'fontconfig.gn');
    const original = readFileSync(definition);
    writeFileSync(definition, 'changed');
    assert.throws(() => claySDK(join(dir, 'moved')), /Invalid locally built Clay SDK file: fontconfig.gn/);
    writeFileSync(definition, original);
  }
  writeFileSync(built.icu, 'corrupt');
  await assert.rejects(installClaySDK(options), /Invalid locally built/);
  writeFileSync(join(copied.dir, 'shutdown.patch'), 'changed');
  assert.throws(() => claySDK(join(dir, 'moved')), /Invalid locally built Clay SDK file: shutdown.patch/);
});

test('extractZip inflates stored and deflated entries, creates parents, normalizes modes, and verifies CRCs', t => {
  const dir = temporary(t), file = join(dir, 'a.zip'), out = join(dir, 'out'), mask = process.umask();
  const big = Buffer.alloc(1 << 20, 7);
  writeFileSync(file, zip([
    { name: 'lib/lib.so', data: Buffer.from('lib'), mode: 0o100775 },
    { name: 'lib/tool.dll', data: Buffer.from('dll'), mode: 0o100666 },
    { name: 'data/icudtl.dat', data: big, method: 0 },
    { name: 'data/plain.bin', data: Buffer.from('plain'), method: 0, mode: 0o100666 },
    { name: 'empty/', data: Buffer.alloc(0), mode: 0o040755 },
    { name: 'nested/a/b/c.txt', data: Buffer.from('deep') },
    { name: 'header.h', data: Buffer.from('#include'), mode: 0 },
  ]));
  assert.equal(extractZip(file, out), 7);
  assert.throws(() => extractZip(file, out), /empty SDK directory/);
  assert.equal(readFileSync(join(out, 'lib/lib.so'), 'utf8'), 'lib');
  assert.ok(readFileSync(join(out, 'data/icudtl.dat')).equals(big));
  assert.equal(readFileSync(join(out, 'data/plain.bin'), 'utf8'), 'plain');
  assert.equal(readFileSync(join(out, 'nested/a/b/c.txt'), 'utf8'), 'deep');
  assert.ok(statSync(join(out, 'empty')).isDirectory());
  assert.deepEqual(files(out), ['data/icudtl.dat', 'data/plain.bin', 'header.h', 'lib/lib.so', 'lib/tool.dll', 'nested/a/b/c.txt']);
  if (process.platform !== 'win32') {
    assert.equal(statSync(join(out, 'lib/lib.so')).mode & 0o777, 0o755 & ~mask);
    assert.equal(statSync(join(out, 'lib/tool.dll')).mode & 0o777, 0o644 & ~mask);
    assert.equal(statSync(join(out, 'data/plain.bin')).mode & 0o777, 0o644 & ~mask);
    assert.equal(statSync(join(out, 'header.h')).mode & 0o777, 0o644 & ~mask);
    assert.equal(statSync(join(out, 'nested/a')).mode & 0o777, 0o755 & ~mask);
  }
});

test('extractZip rejects unsafe paths, links, encryption, unsupported compression, and corrupt archives without writing', t => {
  const dir = temporary(t), out = join(dir, 'out');
  const attempt = (bytes, pattern) => {
    writeFileSync(join(dir, 'x.zip'), bytes);
    assert.throws(() => extractZip(join(dir, 'x.zip'), out), pattern);
  };
  for (const name of ['../escape', '/etc/passwd', 'a/../../b', 'a\\b', 'C:/x', './a', 'a//b', 'a/./b', 'a/../']) {
    attempt(zip([{ name, data: Buffer.from('x') }]), /Unsafe ZIP path/);
  }
  attempt(zip([{ name: 'link', data: Buffer.from('/etc/passwd'), mode: 0o120777 }]), /Unsupported ZIP entry type/);
  attempt(zip([{ name: 'fifo', data: Buffer.alloc(0), mode: 0o010644 }]), /Unsupported ZIP entry type/);
  for (const flags of [1, 0x40]) attempt(zip([{ name: 'enc', data: Buffer.from('x'), flags }]), /Unsupported ZIP entry/);
  attempt(zip([{ name: 'bz', data: Buffer.from('x'), method: 12 }]), /Unsupported ZIP compression/);
  attempt(zip([{ name: 'bad', data: Buffer.from('x'), crc: 1 }]), /Corrupt ZIP entry/);
  attempt(Buffer.from('this is not a zip archive at all'), /Not a ZIP archive/);
  const good = zip([{ name: 'a', data: Buffer.from('a') }]);
  attempt(good.subarray(0, good.length - 10), /Not a ZIP archive/);
  const zip64 = Buffer.from(good);
  zip64.writeUInt16LE(0xffff, good.length - 12);
  attempt(zip64, /multi-disk or ZIP64/);
  const multiDisk = Buffer.from(good);
  multiDisk.writeUInt16LE(1, good.length - 18);
  attempt(multiDisk, /multi-disk or ZIP64/);
  const trailing = Buffer.concat([good, Buffer.from([0])]);
  attempt(trailing, /Not a ZIP archive/);
  mkdirSync(out, { recursive: true });
  assert.deepEqual(readdirSync(out), []);
  const large = Buffer.from(good);
  large.writeUInt32LE(129 * 1024 * 1024, large.readUInt32LE(large.length - 6) + 24);
  attempt(large, /extraction exceeds/);
});

hostTest('claySDK validates the manifest, required files, and the library header for every platform', t => {
  const dir = temporary(t), host = clayHost(), spec = CLAY_PLATFORMS[host];
  fakeSDK(dir, host);
  assert.deepEqual(claySDK(dir), { library: join(dir, 'clay-sdk', spec.library), icu: join(dir, 'clay-sdk', spec.icu), core: join(dir, 'clay-sdk', spec.core[0]),
    dir: join(dir, 'clay-sdk'), platform: host, version: CLAY_RELEASE });
  rmSync(join(dir, 'clay-sdk', spec.icu));
  assert.throws(() => claySDK(dir), /Incomplete Clay SDK in .*: missing data\/icudtl\.dat: run npm run clay:build in the UniKit source checkout$/);
  fakeSDK(dir, host);
  rmSync(join(dir, 'clay-sdk', spec.core[1]));
  assert.throws(() => claySDK(dir), new RegExp(`Incomplete Clay SDK in .*: missing ${escape(spec.core[1])}: run npm run clay:build in the UniKit source checkout$`));
  fakeSDK(dir, host);
  rmSync(join(dir, 'clay-sdk', 'clay-sdk.json'), { force: true });
  assert.throws(() => claySDK(dir), /Missing Clay SDK .*: run npm run clay:build in the UniKit source checkout$/);
  assert.throws(() => claySDK(join(dir, 'nope')), /Missing Clay SDK/);
  writeFileSync(join(dir, 'clay-sdk', 'clay-sdk.json'), '{');
  assert.throws(() => claySDK(dir), /Invalid Clay SDK manifest/);
  writeFileSync(join(dir, 'clay-sdk', 'clay-sdk.json'), JSON.stringify({ release: '4.2.0', platform: host, sha256: spec.sha256 }));
  assert.throws(() => claySDK(dir), /is 4\.2\.0 .* expected 4\.3\.0 /);
  writeFileSync(join(dir, 'clay-sdk', 'clay-sdk.json'), manifest(host));
  writeFileSync(join(dir, 'clay-sdk', spec.library), '');
  assert.throws(() => claySDK(dir), /Incomplete Clay SDK/);
  assert.throws(() => claySDK(dir, 'linux-arm64'), /Unsupported Clay SDK platform linux-arm64: expected darwin-arm64\|darwin-x64\|linux-x64\|win32-x64$/);
  assert.throws(() => clayHost('freebsd', 'x64'), /Unsupported Clay SDK platform freebsd-x64/);
  for (const platform of platforms) {
    const own = join(dir, platform);
    fakeSDK(own, platform);
    assert.equal(claySDK(own, platform).library, join(own, 'clay-sdk', CLAY_PLATFORMS[platform].library));
    const mixed = join(dir, `mixed-${platform}`);
    fakeSDK(mixed, platform, binary(other(platform)));
    assert.throws(() => claySDK(mixed, platform), /is not a .* binary/);
    assert.throws(() => claySDK(mixed, other(platform)), new RegExp(`expected 4\\.3\\.0 ${other(platform)}: run npm run clay:build in the UniKit source checkout$`));
  }
});

hostTest('stageClaySDK copies the validated tree beside a packaged executable, rejects links, and never overwrites', t => {
  const dir = temporary(t), host = clayHost();
  fakeSDK(join(dir, 'debug'), host);
  const staged = stageClaySDK(join(dir, 'debug'), join(dir, 'app'));
  assert.equal(staged.library, join(dir, 'app', 'clay-sdk', CLAY_PLATFORMS[host].library));
  assert.deepEqual(claySDK(join(dir, 'app')), staged);
  if (process.platform !== 'win32') {
    const linked = join(dir, 'alias');
    mkdirSync(linked);
    symlinkSync(staged.dir, join(linked, 'clay-sdk'));
    assert.throws(() => claySDK(linked), /Missing Clay SDK/);
    fakeSDK(join(dir, 'redirect'), host);
    const lib = join(dir, 'redirect', 'clay-sdk', 'lib');
    rmSync(lib, {recursive: true});
    symlinkSync(join(staged.dir, 'lib'), lib);
    assert.throws(() => claySDK(join(dir, 'redirect')), /Unexpected link/);
  }
  assert.deepEqual(files(join(dir, 'app', 'clay-sdk')), files(join(dir, 'debug', 'clay-sdk')));
  if (process.platform !== 'win32') {
    symlinkSync('data/icudtl.dat', join(dir, 'debug', 'clay-sdk', 'icu-link'));
    assert.throws(() => stageClaySDK(join(dir, 'debug'), join(dir, 'linked')), /Unexpected file/);
  }
  assert.throws(() => stageClaySDK(join(dir, 'debug'), join(dir, 'app')), /Clay SDK already staged/);
  assert.throws(() => stageClaySDK(join(dir, 'missing'), join(dir, 'app2')), /Missing Clay SDK/);
  assert.equal(statSync(join(dir, 'app2'), { throwIfNoEntry: false }), undefined);
  rmSync(join(dir, 'debug', 'clay-sdk', 'data'), { recursive: true });
  assert.throws(() => stageClaySDK(join(dir, 'debug'), join(dir, 'app3')), /Incomplete Clay SDK/);
  assert.equal(statSync(join(dir, 'app3'), { throwIfNoEntry: false }), undefined);
});

hostTest('installClaySDK rejects assets that fail the pinned digest and leaves no partial cache or target', async t => {
  const dir = temporary(t), host = clayHost(), spec = CLAY_PLATFORMS[host];
  const options = { dir: join(dir, 'host'), cache: join(dir, 'cache'), log() {} };
  const cache = join(dir, 'cache', host);
  await assert.rejects(installClaySDK({ ...options, fetch: async () => new Response(Buffer.alloc(spec.size)) }),
    new RegExp(`is ${spec.size} bytes [0-9a-f]{64}, expected ${spec.size} bytes ${spec.sha256}$`));
  assert.deepEqual(readdirSync(cache), []);
  await assert.rejects(installClaySDK({ ...options, fetch: async () => new Response(Buffer.alloc(spec.size - 1)) }), /expected .* bytes/);
  await assert.rejects(installClaySDK({ ...options, fetch: async () => new Response(Buffer.alloc(spec.size + 1)) }), /exceeds pinned size/);
  await assert.rejects(installClaySDK({ ...options, fetch: async () => new Response('nope', { status: 404 }) }), /HTTP 404 https:\/\/github\.com\/lynx-family\/lynx\/releases\/download\/4\.3\.0\//);
  await assert.rejects(installClaySDK({ ...options, fetch: async () => new Response(null, { status: 302, headers: { location: 'https://mirror.example.org/lynx.zip' } }) }), /left GitHub/);
  await assert.rejects(installClaySDK({ ...options, fetch: async () => { throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } }); } }), /download failed: .*: ENOTFOUND$/);
  let hops = 0;
  await assert.rejects(installClaySDK({ ...options, fetch: async url => { hops++; return new Response(null, { status: 302, headers: { location: url } }); } }), /HTTP 302 /);
  assert.equal(hops, 6);
  assert.deepEqual(readdirSync(cache), []);
  assert.equal(statSync(options.dir, { throwIfNoEntry: false }), undefined);
  assert.throws(() => claySDK(options.dir), /Missing Clay SDK/);
  await assert.rejects(installClaySDK({ ...options, platform: 'linux-arm64' }), /Unsupported Clay SDK platform/);
});

for (const platform of platforms) {
  test(`installClaySDK installs the pinned ${platform} asset, caches it, and stays idempotent`, async t => {
    const source = asset(platform);
    if (!source) return t.skip(`${CLAY_PLATFORMS[platform].asset} is not in .build; set UNIKIT_CLAY_SDK_NETWORK=1 to download it`);
    const dir = temporary(t), spec = CLAY_PLATFORMS[platform], lines = [];
    let downloads = 0;
    const options = { platform, dir: join(dir, 'host'), cache: join(dir, 'cache'), fetch: async (...args) => {
      const response = await source.fetch(...args);
      if (response.status === 200) downloads++;
      return response;
    }, log: line => lines.push(line) };
    const first = await installClaySDK(options);
    assert.equal(first.status, 'installed');
    assert.equal(first.sha256, spec.sha256);
    assert.equal(first.asset, spec.asset);
    assert.equal(first.library, join(dir, 'host', 'clay-sdk', spec.library));
    assert.equal(first.icu, join(dir, 'host', 'clay-sdk', 'data', 'icudtl.dat'));
    assert.equal(first.core, join(dir, 'host', 'clay-sdk', ...spec.core[0].split('/')));
    assert.equal(downloads, 1);
    assert.deepEqual(readdirSync(join(dir, 'cache', platform)), [spec.asset]);
    assert.deepEqual(readdirSync(join(dir, 'host')), ['clay-sdk']);
    assert.deepEqual(JSON.parse(readFileSync(join(first.dir, 'clay-sdk.json'), 'utf8')), { release: CLAY_RELEASE, platform, asset: spec.asset, sha256: spec.sha256, size: spec.size });
    assert.deepEqual(claySDK(join(dir, 'host'), platform), { library: first.library, icu: first.icu, core: first.core, dir: first.dir, platform, version: CLAY_RELEASE });
    assert.equal((await installClaySDK(options)).status, 'present');
    assert.equal(downloads, 1);
    rmSync(first.dir, { recursive: true });
    assert.equal((await installClaySDK(options)).status, 'installed');
    assert.equal(downloads, 1);
    assert.equal((await installClaySDK({ ...options, force: true })).status, 'installed');
    assert.equal(downloads, 1);
    assert.equal(lines.filter(line => /downloading/.test(line)).length, 1);
    assert.ok(lines.some(line => /using cached/.test(line)));
    writeFileSync(join(dir, 'cache', platform, spec.asset), Buffer.alloc(spec.size));
    rmSync(first.dir, { recursive: true });
    assert.equal((await installClaySDK(options)).status, 'installed');
    assert.equal(downloads, 2);
    assert.equal(lines.filter(line => /downloading/.test(line)).length, 2);
    rmSync(join(first.dir, 'clay-sdk.json'));
    writeFileSync(join(first.dir, 'keep.txt'), 'keep');
    await assert.rejects(installClaySDK(options), /Refusing to replace unmanaged directory/);
    assert.equal(readFileSync(join(first.dir, 'keep.txt'), 'utf8'), 'keep');
    const symbols = exports(first.library, platform.split('-')[0]);
    if (!symbols) return t.skip('nm/objdump not available for the export check');
    assert.match(symbols, /\s_?lynx_view_load_lynx_ml\s/m);
    assert.match(symbols, /\s_?lynx_windowless_renderer_create_with_finalizer\s/m);
  });
}

test('installClaySDK follows GitHub release redirects and extraction matches unzip byte for byte', async t => {
  const platform = 'darwin-arm64', source = asset(platform);
  const reference = fileURLToPath(new URL('../.build/clay-sdk/mac', import.meta.url));
  if (!source?.local || !statSync(reference, { throwIfNoEntry: false })?.isDirectory()) return t.skip('needs .build/clay-sdk/mac.zip and its unzip copy');
  const dir = temporary(t), spec = CLAY_PLATFORMS[platform], bytes = readFileSync(source.local), urls = [];
  const installed = await installClaySDK({ platform, dir: join(dir, 'host'), cache: join(dir, 'cache'), log() {}, fetch: async url => {
    urls.push(url);
    return urls.length === 1 ? new Response(null, { status: 302, headers: { location: 'https://objects.githubusercontent.com/assets/lynx' } })
      : new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
  } });
  assert.deepEqual(urls, [`https://github.com/lynx-family/lynx/releases/download/4.3.0/${spec.asset}`, 'https://objects.githubusercontent.com/assets/lynx']);
  assert.equal(installed.status, 'installed');
  assert.deepEqual(files(installed.dir).filter(file => file !== 'clay-sdk.json'), files(reference));
  assert.deepEqual(dirs(installed.dir), dirs(reference));
  for (const file of files(reference)) assert.ok(readFileSync(join(installed.dir, file)).equals(readFileSync(join(reference, file))), file);
});

hostTest('the clay-sdk CLI prints usage, checks and reports failures under its name without touching the default target', t => {
  const dir = temporary(t), host = clayHost(), spec = CLAY_PLATFORMS[host];
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  const help = run('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /clay-sdk \[--dir DIR\] \[--cache DIR\] \[--platform darwin-arm64\|darwin-x64\|linux-x64\|win32-x64\] \[--check\] \[--force\]/);
  assert.ok(help.stdout.includes(CLAY_DIR));
  const missing = run('--check', '--dir', join(dir, 'x'));
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /^clay-sdk: Missing Clay SDK in .*: run npm run clay:build in the UniKit source checkout\n$/);
  assert.equal(missing.stdout, '');
  for (const args of [['--bogus'], ['extra'], ['--check', '--force'], ['--check', '--cache', 'x'], ['--platform', 'linux'], ['--platform', 'linux', '--check']]) {
    const result = run(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, /^clay-sdk: /);
    assert.equal(result.stdout, '');
  }
  fakeSDK(join(dir, 'host'), host);
  const present = run('--check', '--dir', join(dir, 'host'));
  assert.equal(present.status, 0);
  assert.deepEqual(JSON.parse(present.stdout), { library: join(dir, 'host', 'clay-sdk', spec.library), icu: join(dir, 'host', 'clay-sdk', spec.icu), core: join(dir, 'host', 'clay-sdk', ...spec.core[0].split('/')),
    dir: join(dir, 'host', 'clay-sdk'), platform: host, version: CLAY_RELEASE, status: 'present' });
  const mismatch = run('--check', '--platform', other(host), '--dir', join(dir, 'host'));
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, new RegExp(`^clay-sdk: Clay SDK in .* is 4\\.3\\.0 ${host}, expected 4\\.3\\.0 ${other(host)}: run npm run clay:build in the UniKit source checkout\\n$`));
  assert.equal(statSync(join(dir, 'x'), { throwIfNoEntry: false }), undefined);
});
