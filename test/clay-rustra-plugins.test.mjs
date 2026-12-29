import assert from 'node:assert/strict';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {nativePackages} from '../src/native-packages.mjs';
import {json} from '../src/project.mjs';
import {generateRustraCrate, rustraPlugins} from '../src/rustra-plugins.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'unikit-plugin-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const name = 'unikit-rustra-random';
  const target = 'react-native-get-random-values';
  const plugin = join(root, 'node_modules', name);
  const dep = join(root, 'node_modules', target);
  mkdirSync(dep, {recursive: true});
  cpSync(new URL('../examples/rustra-random/', import.meta.url), plugin, {recursive: true});
  writeFileSync(join(plugin, 'adapter.js'), 'throw new Error("must not run during discovery")');
  writeFileSync(join(dep, 'package.json'), JSON.stringify({name: target, version: '1.11.0'}));
  writeFileSync(join(root, 'package.json'), JSON.stringify({dependencies: {[target]: '*'}, devDependencies: {[name]: '*'}}));
  const plan = (...names) => {
    const p = {root, nativePackages: nativePackages(root, 'linux', 'hermes-fabric')};
    rustraPlugins(p, names);
    return p;
  };
  return {root, name, plugin, dep, plan};
}

test('Rustra metadata is inert until explicitly selected; generated crate retains the engine commands', t => {
  const {root, name, plugin, plan} = fixture(t);
  const disabled = plan();
  assert.equal(disabled.rustraPlugins[0].status, 'disabled');
  assert.equal(disabled.pluginKey, undefined);
  assert.equal(disabled.nativePackages[0].adapter, null);
  const active = plan(name);
  assert.equal(active.nativePackages[0].plugin, name);
  assert.equal(active.pluginKey, plan(name).pluginKey);
  assert.notEqual(active.pluginKey, fixture(t).plan(name).pluginKey);
  assert.ok(!existsSync(active.pluginDir));
  generateRustraCrate({...active, pluginDir: join(root, 'build')});
  const manifest = readFileSync(join(root, 'build/crate/Cargo.toml'), 'utf8');
  const core = readFileSync(new URL('../runtime/portable/core/Cargo.toml', import.meta.url), 'utf8');
  const bridge = /^unikit-bridge = "=([\d.]+)"$/m;
  assert.match(core, bridge);
  assert.equal(manifest.match(bridge)?.[1], core.match(bridge)[1]);
  const source = readFileSync(join(root, 'build/crate/src/lib.rs'), 'utf8');
  assert.match(source, /engine::engine_package_with/);
  assert.match(source, /plugin0::register_commands/);
  assert.ok(!existsSync(join(plugin, 'Cargo.lock')));
  assert.ok(!existsSync(join(plugin, 'target')));
});

test('Rustra rejects mismatches, duplicate selections and adapters outside their package', t => {
  const {name, plugin, dep, plan} = fixture(t);
  assert.throws(() => plan('../other'), /installed direct dependency/);
  assert.throws(() => plan(name, name), /Duplicate/);
  const path = join(plugin, 'package.json');
  const spec = json(path);
  writeFileSync(path, JSON.stringify({...spec, unikitRustra: {...spec.unikitRustra, platforms: ['ios']}}));
  assert.throws(() => plan(name), /unsupported platform/);
  writeFileSync(path, JSON.stringify({...spec, unikitRustra: {...spec.unikitRustra, adapter: '../outside.js'}}));
  writeFileSync(join(plugin, '../outside.js'), '');
  assert.throws(() => plan(name), /Path outside/);
  writeFileSync(path, JSON.stringify(spec));
  writeFileSync(join(dep, 'package.json'), JSON.stringify({name: spec.unikitRustra.target, version: '2.0.0'}));
  assert.throws(() => plan(name), /expected .*1.11.0, found 2.0.0/);
});
