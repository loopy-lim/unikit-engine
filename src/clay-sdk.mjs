#!/usr/bin/env node
import {createHash, randomBytes} from 'node:crypto';
import {closeSync, cpSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync, writeSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {crc32, inflateRawSync} from 'node:zlib';

export const CLAY_RELEASE = '4.3.0';
export const CLAY_COMMIT = 'd2e1ad34870e694e823666276824ead235e904bf';
export const CLAY_CACHE_PATCH = '8bcc9b9ba2c99bc549eeeb2fc0c26436a53e1f022a24d2bdde9ed6f9a9512b48';
export const CLAY_PATCH = '7dce54ad23e4f2d1ba86794e6764e0db2ed23ad00ca720f2820ea3e5838b2d09';
export const CLAY_FONTCONFIG = '0f7b48a07589035e7d6bcf5231a528815dbf4764ed32b05974a2dd1e3b941ea7';
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const origin = `https://github.com/lynx-family/lynx/releases/download/${CLAY_RELEASE}/`;
const fix = 'run bun run clay:build in the UniKit source checkout';
const rebuild = 'run bun run clay:source -- --rebuild in the UniKit source checkout';
const bundles = ['bundles/LynxResources.bundle/Contents/Resources/lynx_core.js', 'bundles/LynxDebugResources.bundle/Contents/Resources/lynx_core_dev.js'];
const scripts = ['lynx_core.js', 'lynx_core_dev.js'];
export const CLAY_PLATFORMS = Object.fromEntries([
  ['darwin-arm64', 'lynx_sdk_macos_arm64.zip', 13264173, '827dcf088f785ac987737ecbff35bce8c37315d4011c25073d01f04f37cfc79d', 'lib/libLynx.dylib', bundles],
  ['darwin-x64', 'lynx_sdk_macos_x64.zip', 13165640, '55dee1a5b29e9af64a7d63ead0b7f844a868627555132e90c8709038a13428a9', 'lib/libLynx.dylib', bundles],
  ['linux-x64', 'lynx_sdk_linux_x64.zip', 16593977, '526fdc8bc835a7ab3162ac4f4e6efe223259e64de21a3a835d5d7a5eb3f2e88d', 'lib/liblynx.so', scripts],
  ['win32-x64', 'lynx_sdk_windows_x64.zip', 9392517, '2352b0a409f6413d9229bd5f50721e76aec9d7d096d4ee41b8cf0b662c74a0b3', 'lib/lynx.dll', scripts],
].map(([key, asset, size, sha256, library, core]) => [key, {asset, size, sha256, library, core, icu: 'data/icudtl.dat'}]));
const targets = fileURLToPath(new URL('../runtime/rust/target/', import.meta.url));
export const CLAY_DIR = join(targets, 'debug');
export const CLAY_CACHE = join(targets, 'clay-sdk-cache');

const expected = Object.keys(CLAY_PLATFORMS).join('|');
const layout = platform => {
  if (!Object.hasOwn(CLAY_PLATFORMS, platform)) throw new Error(`Unsupported Clay SDK platform ${platform}: expected ${expected}`);
  return CLAY_PLATFORMS[platform];
};
export function clayHost(system = process.platform, arch = process.arch) {
  const key = `${system}-${arch}`;
  layout(key);
  return key;
}

function safeName(name) {
  const directory = name.endsWith('/');
  const parts = (directory ? name.slice(0, -1) : name).split('/');
  if (!name || name.length > 512 || /[\0\\:<>"|?*]/.test(name) || name.startsWith('/') || parts.some(part => !part || part === '.' || part === '..')) {
    throw new Error(`Unsafe ZIP path: ${JSON.stringify(name)}`);
  }
  return {parts, directory};
}

function centralDirectory(zip) {
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65535); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50 && i + 22 + zip.readUInt16LE(i + 20) === zip.length) { end = i; break; }
  }
  if (end < 0) throw new Error('Not a ZIP archive');
  const count = zip.readUInt16LE(end + 10), size = zip.readUInt32LE(end + 12), offset = zip.readUInt32LE(end + 16);
  if (zip.readUInt16LE(end + 4) || zip.readUInt16LE(end + 6) || zip.readUInt16LE(end + 8) !== count || count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    throw new Error('Unsupported ZIP archive: multi-disk or ZIP64');
  }
  if (offset + size > end) throw new Error('Corrupt ZIP central directory');
  const list = [];
  let at = offset;
  for (let i = 0; i < count; i++) {
    if (at + 46 > offset + size || zip.readUInt32LE(at) !== 0x02014b50) throw new Error('Corrupt ZIP central directory');
    const nameLength = zip.readUInt16LE(at + 28), extra = zip.readUInt16LE(at + 30), comment = zip.readUInt16LE(at + 32), unix = zip.readUInt32LE(at + 38) >>> 16;
    list.push({name: zip.toString('utf8', at + 46, at + 46 + nameLength), flags: zip.readUInt16LE(at + 8), method: zip.readUInt16LE(at + 10),
      crc: zip.readUInt32LE(at + 16), compressed: zip.readUInt32LE(at + 20), size: zip.readUInt32LE(at + 24), type: unix & 0o170000, exec: unix & 0o100,
      offset: zip.readUInt32LE(at + 42)});
    at += 46 + nameLength + extra + comment;
  }
  if (at !== offset + size) throw new Error('Corrupt ZIP central directory');
  return list;
}

export function extractZip(file, dir) {
  const zip = readFileSync(file);
  const list = centralDirectory(zip);
  const existing = lstatSync(dir, {throwIfNoEntry: false});
  if (existing && (!existing.isDirectory() || readdirSync(dir).length)) throw new Error(`Expected an empty SDK directory: ${dir}`);
  let remaining = 128 * 1024 * 1024;
  mkdirSync(dir, {recursive: true, mode: 0o755});
  for (const entry of list) {
    const {parts, directory} = safeName(entry.name);
    const path = join(dir, ...parts);
    if (directory || entry.type === 0o040000) { mkdirSync(path, {recursive: true, mode: 0o755}); continue; }
    if (entry.type !== 0 && entry.type !== 0o100000) throw new Error(`Unsupported ZIP entry type: ${entry.name}`);
    const at = entry.offset, nameLength = zip.readUInt16LE(at + 26), extra = zip.readUInt16LE(at + 28), start = at + 30 + nameLength + extra, end = start + entry.compressed;
    if (zip.readUInt32LE(at) !== 0x04034b50 || zip.readUInt16LE(at + 6) !== entry.flags || zip.readUInt16LE(at + 8) !== entry.method || entry.flags & 0x41 ||
        zip.toString('utf8', at + 30, at + 30 + nameLength) !== entry.name || end > zip.length) throw new Error(`Unsupported ZIP entry: ${entry.name}`);
    remaining -= entry.size;
    if (remaining < 0) throw new Error('Clay SDK extraction exceeds 128 MiB');
    const data = zip.subarray(start, end);
    const content = entry.method === 8 ? inflateRawSync(data, {maxOutputLength: Math.max(1, entry.size)}) : entry.method === 0 ? data : null;
    if (!content) throw new Error(`Unsupported ZIP compression: ${entry.name}`);
    if (content.length !== entry.size || crc32(content) !== entry.crc) throw new Error(`Corrupt ZIP entry: ${entry.name}`);
    mkdirSync(dirname(path), {recursive: true, mode: 0o755});
    writeFileSync(path, content, {flag: 'wx', mode: entry.exec ? 0o755 : 0o644});
  }
  return list.length;
}

function header(file, length, position) {
  const data = Buffer.alloc(length), fd = openSync(file, 'r');
  try { readSync(fd, data, 0, length, position); } finally { closeSync(fd); }
  return data;
}

function checkBinary(file, key) {
  const h = header(file, 64, 0), [system, arch] = key.split('-');
  let valid = false;
  if (system === 'darwin') {
    valid = h.readUInt32LE(0) === 0xfeedfacf && h.readUInt32LE(4) === (arch === 'arm64' ? 0x0100000c : 0x01000007) && h.readUInt32LE(12) === 6;
  } else if (system === 'linux') {
    valid = h.toString('latin1', 0, 4) === '\x7fELF' && h[4] === 2 && h[5] === 1 && h.readUInt16LE(16) === 3 && h.readUInt16LE(18) === 62;
  } else if (h.toString('latin1', 0, 2) === 'MZ') {
    const pe = h.readUInt32LE(0x3c);
    if (pe >= 64 && pe <= 0x100000) {
      const coff = header(file, 24, pe);
      valid = coff.readUInt32LE(0) === 0x4550 && coff.readUInt16LE(4) === 0x8664 && coff.readUInt16LE(22) & 0x2000;
    }
  }
  if (!valid) throw new Error(`Clay SDK library is not a ${key} binary: ${file}: ${fix}`);
}

export function claySDK(root, platform = clayHost()) {
  const spec = layout(platform);
  const dir = join(resolve(root), 'clay-sdk'), manifest = join(dir, 'clay-sdk.json');
  if (!lstatSync(dir, {throwIfNoEntry: false})?.isDirectory() || !lstatSync(manifest, {throwIfNoEntry: false})?.isFile()) {
    throw new Error(`Missing Clay SDK in ${dir}: ${fix}`);
  }
  let info;
  try { info = JSON.parse(readFileSync(manifest, 'utf8')); } catch { throw new Error(`Invalid Clay SDK manifest ${manifest}: ${fix}`); }
  const built = info?.source !== undefined;
  const validSource = info?.source === CLAY_COMMIT && /^[a-f0-9]{64}$/.test(info.sha256);
  if (info?.release !== CLAY_RELEASE || info.platform !== platform || (built ? !validSource : info.sha256 !== spec.sha256)) {
    throw new Error(`Clay SDK in ${dir} is ${info?.release} ${info?.platform}, expected ${CLAY_RELEASE} ${platform}: ${fix}`);
  }
  const paths = {};
  const files = {library: spec.library, icu: spec.icu, core: spec.core[0], debug: spec.core[1]};
  if (built) files.patch = 'shutdown.patch';
  if (built && (info.cachePatch !== undefined || lstatSync(join(dir, 'no-bts-cache.patch'), {throwIfNoEntry: false}))) {
    if (info.cachePatch !== CLAY_CACHE_PATCH) throw new Error(`Invalid Clay cache patch: ${rebuild}`);
    files.cachePatch = 'no-bts-cache.patch';
  }
  if (built && platform === 'linux-x64') {
    if (info.fontconfig !== CLAY_FONTCONFIG) throw new Error(`Missing or invalid Clay Fontconfig support: ${rebuild}`);
    files.fontconfig = 'fontconfig.gn';
  }
  const pinned = {patch: CLAY_PATCH, cachePatch: CLAY_CACHE_PATCH, fontconfig: CLAY_FONTCONFIG};
  for (const [field, file] of Object.entries(files)) {
    let path = dir;
    for (const part of file.split('/')) {
      path = join(path, part);
      if (lstatSync(path, {throwIfNoEntry: false})?.isSymbolicLink()) throw new Error(`Unexpected link in Clay SDK: ${path}`);
    }
    const stat = lstatSync(path, {throwIfNoEntry: false});
    if (!stat?.isFile() || stat.size === 0) throw new Error(`Incomplete Clay SDK in ${dir}: missing ${file}: ${built ? rebuild : fix}`);
    if (built && sha256(path) !== (pinned[field] ?? info.files?.[file])) {
      throw new Error(`Invalid locally built Clay SDK file: ${file}: ${rebuild}`);
    }
    paths[field] = path;
  }
  checkBinary(paths.library, platform);
  return {library: paths.library, icu: paths.icu, core: paths.core, dir, platform, version: CLAY_RELEASE,
    ...(built && {source: CLAY_COMMIT, patch: CLAY_PATCH, sha256: info.sha256}),
    ...(paths.cachePatch && {cachePatch: CLAY_CACHE_PATCH}),
    ...(paths.fontconfig && {fontconfig: CLAY_FONTCONFIG})};
}

const trusted = url => {
  const {protocol, hostname} = new URL(url);
  return protocol === 'https:' && ['github.com', 'githubusercontent.com'].some(domain => hostname === domain || hostname.endsWith(`.${domain}`));
};

async function download(url, temp, fetch, limit) {
  const signal = AbortSignal.timeout(10 * 60 * 1000), hash = createHash('sha256');
  let size = 0;
  for (let hops = 0; ; hops++) {
    if (!trusted(url)) throw new Error(`Clay SDK download left GitHub: ${url}`);
    const response = await fetch(url, {redirect: 'manual', signal}).catch(error => {
      throw new Error(`Clay SDK download failed: ${url}: ${error.cause?.code ?? error.cause?.message ?? error.message}`);
    });
    if (response.status === 200) {
      const fd = openSync(temp, 'wx');
      try {
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size > limit) throw new Error('Clay SDK download exceeds pinned size');
          hash.update(chunk);
          let offset = 0;
          while (offset < chunk.length) {
            const written = writeSync(fd, chunk, offset, chunk.length - offset);
            if (!written) throw new Error('Short write while caching Clay SDK');
            offset += written;
          }
        }
      } finally { closeSync(fd); }
      return {size, sha256: hash.digest('hex')};
    }
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(response.status) || !location || hops === 5) throw new Error(`Clay SDK download failed: HTTP ${response.status} ${url}`);
    url = new URL(location, url).href;
  }
}

async function pinnedZip(spec, dir, fetch, log) {
  const file = join(dir, spec.asset);
  if (statSync(file, {throwIfNoEntry: false})?.size === spec.size && createHash('sha256').update(readFileSync(file)).digest('hex') === spec.sha256) {
    log(`using cached ${file}`);
    return file;
  }
  mkdirSync(dir, {recursive: true});
  const temp = `${file}.${randomBytes(6).toString('hex')}.part`;
  log(`downloading ${origin}${spec.asset}`);
  try {
    const {size, sha256} = await download(`${origin}${spec.asset}`, temp, fetch, spec.size);
    if (size !== spec.size || sha256 !== spec.sha256) throw new Error(`Clay SDK ${spec.asset} is ${size} bytes ${sha256}, expected ${spec.size} bytes ${spec.sha256}`);
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, {force: true});
    throw error;
  }
  return file;
}

export async function installClaySDK({platform = clayHost(), dir = CLAY_DIR, cache = CLAY_CACHE, fetch = globalThis.fetch, force = false, log = () => {}} = {}) {
  const spec = layout(platform);
  dir = resolve(dir);
  if (!force) {
    try {
      const sdk = claySDK(dir, platform);
      return {...sdk, status: 'present', ...(!sdk.source && {asset: spec.asset, sha256: spec.sha256})};
    } catch (error) {
      if (['shutdown.patch', 'UNIKIT-CHANGES'].some(file => lstatSync(join(dir, 'clay-sdk', file), {throwIfNoEntry: false}))) throw error;
      log(error.message.replace(`: ${fix}`, ''));
    }
  }
  const zip = await pinnedZip(spec, join(resolve(cache), platform), fetch, log);
  return installArchive(zip, dir, {release: CLAY_RELEASE, platform, asset: spec.asset, sha256: spec.sha256, size: spec.size});
}

export function installBuiltClaySDK(zip, patch, {platform = clayHost(), dir = CLAY_DIR, verify, cachePatch} = {}) {
  if (sha256(patch) !== CLAY_PATCH) throw new Error('Unexpected Clay shutdown patch');
  if (cachePatch && sha256(cachePatch) !== CLAY_CACHE_PATCH) throw new Error('Unexpected Clay cache patch');
  layout(platform);
  return installArchive(zip, resolve(dir), {release: CLAY_RELEASE, platform, source: CLAY_COMMIT, sha256: sha256(zip)}, patch, verify, cachePatch);
}

function installArchive(zip, dir, info, patch, verify, cachePatch) {
  const {platform} = info;
  mkdirSync(dir, {recursive: true});
  const staging = mkdtempSync(join(dir, '.clay-sdk-'));
  try {
    const sdk = join(staging, 'clay-sdk');
    extractZip(zip, sdk);
    if (patch) {
      const spec = layout(platform);
      info.files = Object.fromEntries([spec.library, spec.icu, ...spec.core].map(file => [file, sha256(join(sdk, file))]));
      writeFileSync(join(sdk, 'shutdown.patch'), readFileSync(patch), {flag: 'wx'});
      let changes = `UniKit modified Lynx ${info.source}: release Clay services and drain callbacks before destroying task runners. See shutdown.patch.\n`;
      if (cachePatch) {
        info.cachePatch = CLAY_CACHE_PATCH;
        writeFileSync(join(sdk, 'no-bts-cache.patch'), readFileSync(cachePatch), {flag: 'wx'});
        changes += 'Limit background JS caching, release cursor entries and skip unobserved exposure bookkeeping. See no-bts-cache.patch.\n';
      }
      if (platform === 'linux-x64') {
        info.fontconfig = CLAY_FONTCONFIG;
        writeFileSync(join(sdk, 'fontconfig.gn'), readFileSync(new URL('../runtime/rust/clay/fontconfig.gn', import.meta.url)), {flag: 'wx'});
        changes += 'Linux: enable system font fallback with Fontconfig. See fontconfig.gn.\n';
      }
      writeFileSync(join(sdk, 'UNIKIT-CHANGES'), changes, {flag: 'wx'});
    }
    writeFileSync(join(sdk, 'clay-sdk.json'), JSON.stringify(info) + '\n', {flag: 'wx'});
    claySDK(staging, platform);
    verify?.(staging);
    const dest = join(dir, 'clay-sdk'), backup = `${staging}-previous`;
    const existing = lstatSync(dest, {throwIfNoEntry: false});
    if (existing) {
      if (!existing.isDirectory() || !lstatSync(join(dest, 'clay-sdk.json'), {throwIfNoEntry: false})?.isFile()) {
        throw new Error(`Refusing to replace unmanaged directory: ${dest}`);
      }
      renameSync(dest, backup);
    }
    try { renameSync(join(staging, 'clay-sdk'), dest); }
    catch (error) {
      if (existing) renameSync(backup, dest);
      throw error;
    }
    if (existing) rmSync(backup, {recursive: true});
  } finally { rmSync(staging, {recursive: true, force: true}); }
  return {...claySDK(dir, platform), status: 'installed', ...(!patch && {asset: info.asset, sha256: info.sha256})};
}

export function stageClaySDK(from, to) {
  const sdk = claySDK(from), dest = join(resolve(to), 'clay-sdk');
  if (lstatSync(dest, {throwIfNoEntry: false})) throw new Error(`Clay SDK already staged in ${dest}`);
  mkdirSync(resolve(to), {recursive: true});
  cpSync(sdk.dir, dest, {recursive: true, filter(path) {
    const entry = lstatSync(path);
    if (!entry.isDirectory() && !entry.isFile()) throw new Error(`Unexpected file in Clay SDK: ${path}`);
    return true;
  }});
  return claySDK(to);
}

const usage = `clay-sdk [--dir DIR] [--cache DIR] [--platform darwin-arm64|darwin-x64|linux-x64|win32-x64] [--check] [--force]`;

async function main(argv) {
  const {values} = parseArgs({args: argv, options: {help: {type: 'boolean', short: 'h'}, dir: {type: 'string'}, cache: {type: 'string'},
    platform: {type: 'string'}, check: {type: 'boolean'}, force: {type: 'boolean'}}});
  if (values.help) return console.log(`Install the official Lynx ${CLAY_RELEASE} Clay SDK for this host from ${origin}
${usage}
DIR is the executable directory; the SDK lands in DIR/clay-sdk. Default DIR: ${CLAY_DIR}
--check only validates the SDK. Prints {library, icu, core, dir, platform, version, status} as JSON.`);
  if (values.platform) layout(values.platform);
  if (values.check && (values.force || values.cache)) throw new Error(usage);
  const platform = values.platform ?? clayHost();
  const dir = values.dir ? resolve(values.dir) : CLAY_DIR;
  if (values.check) return console.log(JSON.stringify({...claySDK(dir, platform), status: 'present'}));
  const result = await installClaySDK({platform, dir, cache: values.cache ? resolve(values.cache) : CLAY_CACHE, force: values.force,
    log: line => console.error(`clay-sdk: ${line}`)});
  console.log(JSON.stringify(result));
}

const self = fileURLToPath(import.meta.url);
const direct = import.meta.main ?? (process.argv[1] && resolve(process.argv[1]).toLowerCase() === self.toLowerCase());
if (direct) {
  main(process.argv.slice(2)).catch(error => { console.error(`clay-sdk: ${error.code?.startsWith('ERR_PARSE_ARGS_') ? usage : error.message}`); process.exitCode = 1; });
}
