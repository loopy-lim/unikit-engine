import {copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {digest, inside, json} from './project.mjs';

const engine = fileURLToPath(new URL('../', import.meta.url));
const core = join(engine, 'runtime/portable/core');
const npmName = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/;

function file(root, name) {
  const path = realpathSync(resolve(root, name));
  inside(root, path);
  if (!statSync(path).isFile()) throw new Error(`Expected plugin file: ${path}`);
  return path;
}

export function rustraPlugins(p, selected = []) {
  const manifest = join(p.root, 'package.json');
  const pkg = json(manifest);
  const require = createRequire(manifest);
  const dependencies = {...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.devDependencies};
  function installed(name) {
    if (!npmName.test(name) || !Object.hasOwn(dependencies, name)) return;
    const path = require.resolve.paths(name)?.map(base => join(base, name, 'package.json')).find(existsSync);
    if (path) return {dir: dirname(realpathSync(path)), pkg: json(path)};
  }
  const names = new Set(selected);
  if (names.size !== selected.length) throw new Error('Duplicate --rustra-plugin');
  const plugins = [];
  for (const name of new Set([...selected, ...Object.keys(dependencies)])) {
    const enabled = names.has(name);
    const dep = installed(name);
    const spec = dep?.pkg.unikitRustra;
    if (!enabled) {
      if (spec) plugins.push({name, version: dep.pkg.version, status: 'disabled'});
      continue;
    }
    if (!spec || dep.pkg.name !== name) throw new Error(`${name}: expected an installed direct dependency with unikitRustra metadata`);
    const {platforms, target, versions, module, cargo, adapter} = spec;
    if (!Array.isArray(platforms) || !platforms.includes('linux-x64')) throw new Error(`${name}: unsupported platform linux-x64`);
    if (typeof target !== 'string' || !npmName.test(target) || !Array.isArray(versions) || !versions.length ||
        !versions.every(v => typeof v === 'string' && v) || typeof module !== 'string' || !/^[A-Za-z][\w]*$/.test(module) ||
        typeof cargo !== 'string' || !/^[A-Za-z][\w-]*$/.test(cargo) || typeof adapter !== 'string' || !adapter.endsWith('.js')) {
      throw new Error(`${name}: invalid unikitRustra metadata`);
    }
    const actual = installed(target);
    if (actual?.pkg.name !== target || !versions.includes(actual.pkg.version)) {
      throw new Error(`${name}: expected ${target} ${versions.join(' or ')}, found ${actual?.pkg.version ?? 'not installed'}`);
    }
    const native = p.nativePackages?.find(dep => dep.name === target);
    if (native?.adapter || plugins.some(plugin => plugin.target === target || plugin.module === module) ||
        p.nativePackages?.some(dep => dep.adapter === module)) throw new Error(`${name}: conflicting adapter for ${target} / ${module}`);
    file(dep.dir, 'Cargo.toml');
    plugins.push({name, version: dep.pkg.version, status: 'selected', target, targetVersion: actual.pkg.version,
      targetDir: actual.dir, module, cargo, dir: dep.dir, adapter: file(dep.dir, adapter)});
    const link = {adapter: module, support: 'plugin', plugin: name};
    if (native) Object.assign(native, link);
    else p.nativePackages.push({name: target, version: actual.pkg.version, ...link});
  }
  p.rustraPlugins = plugins;
  if (selected.length) {
    p.pluginKey = digest(JSON.stringify([p.root, plugins.filter(plugin => plugin.status === 'selected')]));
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
unikit-bridge = "=0.13.0"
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
