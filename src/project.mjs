import { createHash } from 'node:crypto';
import { accessSync, closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const json = path => JSON.parse(readFileSync(path, 'utf8'));
export const digest = data => createHash('sha256').update(data).digest('hex');

export function inside(root, path) {
  const rel = relative(root, path);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Path outside ${root}: ${path}`);
  }
  return rel;
}

const machines = { x64: 62, arm64: 183 };

export function resolveHost(env = process.env, arch = process.arch) {
  if (process.platform !== 'linux' || !Object.hasOwn(machines, process.arch) || !Object.hasOwn(machines, arch)) {
    throw new Error('Requires Linux x86_64 or ARM64');
  }
  if (arch !== process.arch && !env.UNIKIT_DESKTOP_HOST) {
    throw new Error(`Set UNIKIT_DESKTOP_HOST to a Linux ${arch} host for cross-packaging`);
  }
  const target = env.UNIKIT_DESKTOP_HOST || fileURLToPath(new URL('../.build/runtime/rn-host', import.meta.url));
  if (!statSync(target, { throwIfNoEntry: false })) {
    const build = arch === 'x64' && process.arch === arch ? 'Run bun run runtime:build in unikit-engine or set' : 'Set';
    throw new Error(`Missing runtime: ${target}. ${build} UNIKIT_DESKTOP_HOST to a Linux ${arch} host`);
  }
  const host = realpathSync(target);
  if (!statSync(host).isFile()) throw new Error(`Not a host executable: ${host}`);
  accessSync(host, constants.X_OK);
  checkElf(host, arch, { allowWrapper: arch === process.arch });
  return host;
}

export function checkElf(host, arch, { allowWrapper = false, library = false } = {}) {
  let fd;
  try {
    fd = openSync(host, 'r');
  } catch (error) {
    if (allowWrapper && error.code === 'EACCES') return;
    throw error;
  }
  try {
    const header = Buffer.alloc(64);
    const length = readSync(fd, header);
    if (allowWrapper && header.toString('latin1', 0, 2) === '#!') return;
    const type = header.readUInt16LE(16);
    const entry = header.readBigUInt64LE(24);
    const validRole = library ? type === 3 && entry === 0n : (type === 2 || type === 3) && entry !== 0n;
    const offset = header.readBigUInt64LE(32);
    const count = header.readUInt16LE(56);
    if (length !== header.length || !validRole || header.toString('latin1', 0, 4) !== '\x7fELF' ||
        header[4] !== 2 || header[5] !== 1 || header.readUInt16LE(18) !== machines[arch] ||
        header.readUInt16LE(54) !== 56 || count === 0 || offset < 64n ||
        offset + BigInt(count * 56) > fstatSync(fd, { bigint: true }).size) {
      throw new Error(`Expected a Linux ${arch} ${library ? 'shared library' : 'host'}: ${host}`);
    }
  } finally {
    closeSync(fd);
  }
}

export function resolveEntry(root, main, override, platform = 'ios') {
  const requested = override ?? (typeof main === 'string' && main.trim() ? main : 'index');
  if (!requested.trim()) throw new Error('Missing entry: use --entry FILE');
  const base = resolve(root, requested);
  const candidates = [base];
  const suffixes = ['ios', 'android'].includes(platform) ? [`.${platform}`, '.native', ''] : [`.${platform}`, '.native', '', '.ios'];
  for (const stem of [base, join(base, 'index')]) {
    for (const extension of ['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs']) {
      for (const suffix of suffixes) candidates.push(`${stem}${suffix}.${extension}`);
    }
  }
  const file = candidates.find(path => statSync(path, { throwIfNoEntry: false })?.isFile());
  if (!file) throw new Error(`Missing entry ${requested}: use --entry FILE`);
  return inside(realpathSync(root), realpathSync(file));
}

export function metroRequire(require) {
  try {
    require.resolve('metro/package.json');
    return require;
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    const rn = createRequire(require.resolve('react-native/package.json'));
    return createRequire(rn.resolve('@react-native/community-cli-plugin/package.json'));
  }
}

const allowedConfigKeys = new Set(['app', 'entry', 'viewport', 'fixed', 'resizable', 'profile', 'safeArea']);

export function readProjectConfig(root, pkg = json(join(root, 'package.json'))) {
  const file = join(root, 'unikit.json');
  const fileStat = lstatSync(file, { throwIfNoEntry: false });
  if (fileStat?.isSymbolicLink()) {
    throw new Error('Invalid unikit.json: symlinks are not allowed');
  }
  const hasFile = fileStat?.isFile() === true;
  const hasPkg = pkg.unikit !== undefined;
  if (hasFile && hasPkg) {
    throw new Error('Define UniKit defaults in either unikit.json or package.json#unikit, not both');
  }
  if (!hasFile && !hasPkg) return { source: null, values: {} };
  const source = hasFile ? 'unikit.json' : 'package.json#unikit';
  let raw;
  try {
    raw = hasFile ? json(file) : pkg.unikit;
  } catch (error) {
    throw new Error(`Invalid ${source}: ${error.message}`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Invalid ${source}: expected a JSON object`);
  }
  const values = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!allowedConfigKeys.has(key)) {
      if (key === 'rustraPlugins' || key === 'rustraPlugin' || key === 'plugins') {
        throw new Error(`Invalid ${source}: "${key}" is not allowed in config; pass --rustra-plugin explicitly`);
      }
      throw new Error(`Invalid ${source}: unknown option "${key}"`);
    }
    if (key === 'fixed' || key === 'resizable') {
      if (typeof value !== 'boolean') throw new Error(`Invalid ${source}: "${key}" must be a boolean`);
    } else if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
      throw new Error(`Invalid ${source}: "${key}" must be a non-empty string`);
    }
    values[key] = value;
  }
  if (values.fixed !== undefined && values.resizable !== undefined) {
    throw new Error(`Invalid ${source}: cannot specify both fixed and resizable`);
  }
  return { source, values };
}

export function resolveAppName(root, pkg, options = {}, configValues = {}) {
  const config = join(root, 'app.json');
  const appJson = statSync(config, { throwIfNoEntry: false }) ? json(config) : null;
  const fromAppJson = typeof appJson?.name === 'string' && appJson.name.trim()
    ? appJson.name
    : typeof appJson?.expo?.name === 'string' && appJson.expo.name.trim()
      ? appJson.expo.name
      : undefined;
  const app = options.app ?? configValues.app ?? fromAppJson ?? pkg.name;
  if (typeof app !== 'string' || !app.trim() || app.includes('\0')) throw new Error('Missing AppRegistry name: use --app NAME');
  return app;
}

export function versionPins(options = {}) {
  return options.nativeBuild
    ? { 'react-native': '0.89.1' }
    : { react: '19.3.0', 'react-native': '0.89.1', metro: '0.88.2', '@react-native/metro-config': '0.89.1' };
}

export function isCompatibleVersion(name, installed, expected, options = {}) {
  if (installed === expected) return true;
  return Boolean(options.desktopFabric && name === 'react' && installed === '19.3.1');
}

export function project(directory, options = {}, env = process.env) {
  const root = realpathSync(directory);
  const manifest = join(root, 'package.json');
  if (!statSync(manifest, { throwIfNoEntry: false })?.isFile()) {
    throw new Error('No package.json here. Run unikit-engine in a React Native app or pass ./path/to/app.');
  }
  const pkg = json(manifest);
  const projectConfig = readProjectConfig(root, pkg);
  const app = resolveAppName(root, pkg, options, projectConfig.values);
  const nativeEntry = options.nativeBuild && options.entry === undefined && projectConfig.values.entry === undefined;
  const entry = nativeEntry ? null : resolveEntry(root, pkg.main, options.entry ?? projectConfig.values.entry, options.platform?.[0]);
  const require = createRequire(manifest);
  const metro = options.nativeBuild ? null : metroRequire(require);
  const versions = {};
  for (const [name, expected] of Object.entries(versionPins(options))) {
    const resolver = name === 'metro' ? metro : require;
    const installed = json(resolver.resolve(`${name}/package.json`)).version;
    if (!isCompatibleVersion(name, installed, expected, options)) throw new Error(`${name}: expected ${expected}, found ${installed}`);
    versions[name] = installed;
  }
  if (!options.nativeBuild) require.resolve('react-native/setup-env');
  const id = digest(JSON.stringify([root, app]));
  const base = (key, fallback) => join(isAbsolute(env[key] || '') ? env[key] : join(homedir(), fallback), 'unikit-desktop', id);
  return {
    root, app, entry, versions,
    cache: base('XDG_CACHE_HOME', '.cache'),
    data: base('XDG_DATA_HOME', '.local/share'),
    ...(projectConfig.source && { projectConfig }),
  };
}
