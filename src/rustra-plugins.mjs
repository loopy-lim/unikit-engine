import {copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {digest, inside, json} from './project.mjs';

const engine = fileURLToPath(new URL('../', import.meta.url));
const core = join(engine, 'runtime/portable/core');
const examples = join(engine, 'examples');
const npmName = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/;

function file(root, name) {
  const path = realpathSync(resolve(root, name));
  inside(root, path);
  if (!statSync(path).isFile()) throw new Error(`Expected plugin file: ${path}`);
  return path;
}

export function builtinRustraCatalog(examplesDir = examples) {
  const catalog = new Map();
  if (!existsSync(examplesDir)) return catalog;
  for (const entry of readdirSync(examplesDir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const dir = join(examplesDir, entry.name);
    const manifest = join(dir, 'package.json');
    if (!existsSync(manifest)) continue;
    const pkg = json(manifest);
    const spec = pkg.unikitRustra;
    if (!spec || Array.isArray(spec) || (spec.scope && spec.scope !== 'package')) continue;
    if (typeof pkg.name !== 'string' || !npmName.test(pkg.name) || typeof spec.target !== 'string') continue;
    catalog.set(pkg.name, {dir: realpathSync(dir), pkg, source: 'builtin'});
  }
  return catalog;
}

function pluginPlatformTag(p) {
  const platform = p.platform ?? 'linux';
  const arch = p.arch ?? process.arch;
  if (platform === 'linux') return `linux-${arch}`;
  if (platform === 'macos') return `darwin-${arch}`;
  if (platform === 'windows') return `win32-${arch}`;
  return `${platform}-${arch}`;
}

export function rustraPlugins(p, selected = []) {
  const platformTag = pluginPlatformTag(p);
  const root = realpathSync(p.root);
  const manifest = join(root, 'package.json');
  const pkg = json(manifest);
  const require = createRequire(manifest);
  const dependencies = {...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.devDependencies};
  const targetDependencies = {...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies};
  function installedIn(map, name) {
    if (!npmName.test(name) || !Object.hasOwn(map, name)) return;
    const path = require.resolve.paths(name)?.map(base => join(base, name, 'package.json')).find(existsSync);
    if (path) return {dir: dirname(realpathSync(path)), pkg: json(path)};
  }
  const installed = name => installedIn(dependencies, name);
  const catalog = builtinRustraCatalog();
  function resolvePlugin(name) {
    const direct = installed(name);
    if (direct) return direct;
    const builtin = catalog.get(name);
    if (builtin && installedIn(targetDependencies, builtin.pkg.unikitRustra.target)) return builtin;
  }
  const choices = selected.flatMap(group => group.split(','));
  if (choices.includes('')) throw new Error('Invalid --rustra-plugin package name');
  const names = new Set(choices);
  if (names.size !== choices.length) throw new Error('Duplicate --rustra-plugin');
  const plugins = [];
  const bound = new Set();
  function match(name, dep) {
    const metadata = dep?.pkg.unikitRustra;
    if (!metadata || dep.pkg.name !== name) throw new Error(`${name}: expected an installed direct dependency with unikitRustra metadata`);
    const matches = Array.isArray(metadata) ? metadata.filter(item => item?.scope === 'app' && item.target === pkg.name) : [metadata];
    if (matches.length !== 1) throw new Error(`${name}: expected exactly one app binding for ${pkg.name}`);
    const spec = matches[0];
    const {platforms, target, versions, module, cargo, adapter, scope = 'package'} = spec;
    if (!Array.isArray(platforms) || !platforms.includes(platformTag)) throw new Error(`${name}: unsupported platform ${platformTag}`);
    const local = scope === 'app';
    const validTarget = typeof target === 'string' && (npmName.test(target) || (local && /^[A-Za-z0-9][\w.-]*$/.test(target)));
    if (spec.packageEntry !== undefined && (local || typeof spec.packageEntry !== 'string' ||
        !/^(?:[\w-]+\/)*[\w.-]+\.js$/.test(spec.packageEntry))) throw new Error(`${name}: invalid packageEntry`);
    if ((!local && scope !== 'package') || !validTarget ||
        !Array.isArray(versions) || !versions.length ||
        !versions.every(v => typeof v === 'string' && v) || typeof module !== 'string' || !/^[A-Za-z][\w]*$/.test(module) ||
        typeof cargo !== 'string' || !/^[A-Za-z][\w-]*$/.test(cargo) || typeof adapter !== 'string' || !adapter.endsWith('.js')) {
      throw new Error(`${name}: invalid unikitRustra metadata`);
    }
    const actual = local ? {pkg, dir: root} : (installed(target) ?? installedIn(targetDependencies, target));
    if (actual?.pkg.name !== target || !versions.includes(actual.pkg.version)) {
      throw new Error(`${name}: expected ${target} ${versions.join(' or ')}, found ${actual?.pkg.version ?? 'not installed'}`);
    }
    const native = !local && p.nativePackages?.find(dep => dep.name === target && dep.scope !== 'app');
    if (native?.adapter || plugins.some(plugin => plugin.status === 'selected' && ((!local && plugin.scope !== 'app' && plugin.target === target) || plugin.module === module)) ||
        p.nativePackages?.some(dep => dep.adapter === module)) throw new Error(`${name}: conflicting adapter for ${target} / ${module}`);
    return {spec, actual, native, local};
  }
  const builtinCandidates = [...catalog.entries()]
    .filter(([name, entry]) => !Object.hasOwn(dependencies, name) && installedIn(targetDependencies, entry.pkg.unikitRustra.target))
    .map(([name]) => name);
  for (const name of new Set([...names, ...Object.keys(dependencies), ...builtinCandidates])) {
    const dep = resolvePlugin(name);
    if (!names.has(name)) {
      if (!dep?.pkg.unikitRustra) continue;
      const entry = {name, version: dep.pkg.version, status: 'disabled', ...(dep.source && {source: dep.source})};
      try {
        const {spec, actual} = match(name, dep);
        Object.assign(entry, {target: spec.target, targetVersion: actual.pkg.version, module: spec.module,
          metadataMatch: true, selectArgs: ['--rustra-plugin', name]});
      } catch (error) {
        const target = !Array.isArray(dep.pkg.unikitRustra) && typeof dep.pkg.unikitRustra?.target === 'string'
          ? dep.pkg.unikitRustra.target : undefined;
        Object.assign(entry, {metadataMatch: false, reason: error.message, ...(target && {target})});
      }
      plugins.push(entry);
      continue;
    }
    const {spec, actual, native, local} = match(name, dep);
    const {target, module, cargo, adapter, scope} = spec;
    const bindings = (Array.isArray(spec.appBinding) ? spec.appBinding : spec.appBinding === undefined ? [] : [spec.appBinding]).map(item => {
      const {source, sha256, replacement} = item ?? {};
      if (!local || typeof source !== 'string' || !/^src\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.[jt]sx?$/.test(source) ||
          source.split('/').includes('node_modules') ||
          typeof replacement !== 'string' || !replacement.endsWith('.js')) throw new Error(`${name}: invalid app binding`);
      const path = file(root, source);
      if (path !== join(root, source) || digest(readFileSync(path)) !== sha256 || bound.has(path)) {
        throw new Error(`${name}: unexpected or duplicate app binding ${source}`);
      }
      bound.add(path);
      return {path, sha256, replacement: file(dep.dir, replacement)};
    });
    const libraries = spec.linuxLibraries ?? [];
    if (!Array.isArray(libraries) || !libraries.every(lib => typeof lib === 'string' && /^[A-Za-z][A-Za-z0-9_.+-]{0,63}$/.test(lib))) {
      throw new Error(`${name}: invalid Linux link libraries`);
    }
    const macosFrameworks = spec.macosFrameworks ?? [];
    if (!Array.isArray(macosFrameworks) || !macosFrameworks.every(fw => typeof fw === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(fw))) {
      throw new Error(`${name}: invalid macOS frameworks`);
    }
    const windowsLibraries = spec.windowsLibraries ?? [];
    if (!Array.isArray(windowsLibraries) || !windowsLibraries.every(lib => typeof lib === 'string' && /^[A-Za-z][A-Za-z0-9_.+-]{0,63}$/.test(lib))) {
      throw new Error(`${name}: invalid Windows link libraries`);
    }
    file(dep.dir, 'Cargo.toml');
    plugins.push({name, version: dep.pkg.version, status: 'selected', ...(dep.source && {source: dep.source}), target, targetVersion: actual.pkg.version, ...(bindings.length && {bindings}),
      ...(spec.packageEntry && {packageEntry: file(dep.dir, spec.packageEntry)}),
      ...(libraries.length && {libraries}),
      ...(macosFrameworks.length && {macosFrameworks}),
      ...(windowsLibraries.length && {windowsLibraries}),
      ...(local ? {scope} : {targetDir: actual.dir}), module, cargo, dir: dep.dir, adapter: file(dep.dir, adapter)});
    const link = {adapter: module, support: 'plugin', plugin: name, ...(local && {scope})};
    if (native) Object.assign(native, link);
    else p.nativePackages.push({name: target, version: actual.pkg.version, ...link});
  }
  p.rustraPlugins = plugins;
  if (selected.length) {
    p.pluginKey = digest(JSON.stringify([root, platformTag, plugins.filter(plugin => plugin.status === 'selected')]));
    p.pluginDir = join(engine, '.build/rustra-plugins', p.pluginKey);
  }
}

export function generateRustraCrate(p) {
  const dir = join(p.pluginDir, 'crate');
  mkdirSync(join(dir, 'src/bin'), {recursive: true});
  const plugins = p.rustraPlugins.filter(plugin => plugin.status === 'selected');
  const write = (name, text) => {
    const path = join(dir, name);
    if (!existsSync(path) || readFileSync(path, 'utf8') !== text) writeFileSync(path, text);
  };
  write('linux-libraries', [...new Set(plugins.flatMap(plugin => plugin.libraries ?? []))].join(';'));
  const macosFrameworks = [...new Set(plugins.flatMap(plugin => plugin.macosFrameworks ?? []))].join(';');
  if (macosFrameworks) write('macos-frameworks', macosFrameworks);
  const windowsLibraries = [...new Set(plugins.flatMap(plugin => plugin.windowsLibraries ?? []))].join(';');
  if (windowsLibraries) write('windows-libraries', windowsLibraries);
  write('Cargo.toml', `[workspace]
[package]
name = "unikit-plugin-host"
version = "0.0.0"
edition = "2024"
publish = false
[lib]
name = "unikit_engine_core"
crate-type = ["rlib", "staticlib"]
[dependencies]
engine = { package = "unikit-engine-core", path = ${JSON.stringify(core)}, features = ["external-entry"] }
unikit-bridge = "=0.13.1"
${plugins.map(({dir, cargo}, i) => `plugin${i} = { package = "${cargo}", path = ${JSON.stringify(dir)} }`).join('\n')}
`);
  write('src/lib.rs', `pub fn engine_package() -> unikit_bridge::Package {
    engine::engine_package_with(|builder| {
${plugins.map((_, i) => `        let builder = plugin${i}::register_commands(builder);`).join('\n')}
        builder
    })
}
unikit_bridge::native_entry!(engine_package);
`);
  write('src/bin/schema.rs', readFileSync(join(core, 'src/bin/schema.rs'), 'utf8'));
  if (!existsSync(join(dir, 'Cargo.lock'))) copyFileSync(join(core, 'Cargo.lock'), join(dir, 'Cargo.lock'));
}
