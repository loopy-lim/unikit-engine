import assert from 'node:assert/strict';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {nativePackages} from '../src/native-packages.mjs';
import {digest, json} from '../src/project.mjs';
import {generateRustraCrate, rustraPlugins} from '../src/rustra-plugins.mjs';

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'unikit-plugin-')));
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

test('package entry substitution requires an approved package-local JS file', t => {
  const {name, plugin, dep, plan} = fixture(t);
  const path = join(plugin, 'package.json');
  const pkg = json(path);
  const update = packageEntry => writeFileSync(path, JSON.stringify({...pkg, unikitRustra: {...pkg.unikitRustra, packageEntry}}));
  const original = plan(name).pluginKey;
  update('adapter.js');
  assert.equal(plan().rustraPlugins[0].packageEntry, undefined);
  assert.equal(plan(name).rustraPlugins[0].packageEntry, join(plugin, 'adapter.js'));
  assert.notEqual(plan(name).pluginKey, original);
  for (const entry of ['../adapter.js', '/adapter.js', 'entry.json', 'a/../b.js', null]) {
    update(entry);
    assert.throws(() => plan(name), /invalid packageEntry/);
  }
  symlinkSync(join(dep, 'package.json'), join(plugin, 'escape.js'));
  update('escape.js');
  assert.throws(() => plan(name), /Path outside/);
});

test('Rustra metadata is inert until explicitly selected; generated crate retains the engine commands', t => {
  const {root, name, plugin, plan} = fixture(t);
  const disabled = plan();
  assert.equal(disabled.rustraPlugins[0].status, 'disabled');
  assert.equal(disabled.rustraPlugins[0].metadataMatch, true);
  assert.deepEqual(disabled.rustraPlugins[0].selectArgs, ['--rustra-plugin', name]);
  assert.equal(disabled.pluginKey, undefined);
  assert.equal(disabled.nativePackages[0].adapter, null);
  const active = plan(name);
  assert.equal(active.nativePackages[0].plugin, name);
  assert.equal(active.pluginKey, plan(name).pluginKey);
  assert.throws(() => plan(`${name},${name}`), /Duplicate --rustra-plugin/);
  assert.throws(() => plan(`${name},`), /Invalid --rustra-plugin/);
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

test('Symlinked project root resolves plugin files against the real path', t => {
  const {root, name, plugin} = fixture(t);
  const alias = `${root}-alias`;
  symlinkSync(root, alias);
  t.after(() => rmSync(alias, {force: true}));
  const spec = json(join(plugin, 'package.json'));
  const binding = {source: 'src/Native.tsx', sha256: digest('original'), replacement: 'adapter.js'};
  writeFileSync(join(plugin, 'package.json'), JSON.stringify({...spec, unikitRustra: {...spec.unikitRustra, scope: 'app', target: 'symlink-app', appBinding: binding}}));
  writeFileSync(join(root, 'package.json'), JSON.stringify({name: 'symlink-app', version: '1.11.0', dependencies: {[name]: '*'}}));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, binding.source), 'original');
  const run = rootPath => {
    const p = {root: rootPath, nativePackages: nativePackages(rootPath, 'linux', 'hermes-fabric')};
    rustraPlugins(p, [name]);
    return p;
  };
  const real = run(root);
  const linked = run(alias);
  assert.equal(linked.rustraPlugins[0].status, 'selected');
  assert.deepEqual(linked.rustraPlugins[0].bindings, real.rustraPlugins[0].bindings);
  assert.equal(linked.pluginKey, real.pluginKey);
});

test('App-scoped Rustra modules match the app itself, not an installed dependency', t => {
  const {root, name, plugin, plan} = fixture(t);
  const manifest = join(root, 'package.json');
  const spec = json(join(plugin, 'package.json'));
  const target = spec.unikitRustra.target;
  writeFileSync(join(plugin, 'package.json'), JSON.stringify({...spec, unikitRustra: {...spec.unikitRustra, scope: 'app'}}));
  writeFileSync(manifest, JSON.stringify({...json(manifest), name: 'another-app', version: '1.11.0'}));
  assert.throws(() => plan(name), /expected react-native-get-random-values/);
  writeFileSync(manifest, JSON.stringify({name: target, version: '1.11.0', devDependencies: {[name]: '*'}}));
  const app = plan(name);
  assert.equal(app.rustraPlugins[0].scope, 'app');
  assert.equal(app.nativePackages.find(item => item.plugin === name).scope, 'app');
  writeFileSync(manifest, JSON.stringify({...json(manifest), version: '1.10.0'}));
  const mismatch = plan().rustraPlugins[0];
  assert.equal(mismatch.metadataMatch, false);
  assert.match(mismatch.reason, /found 1.10.0/);
  assert.equal(mismatch.selectArgs, undefined);
  assert.throws(() => plan(name), /found 1.10.0/);
  writeFileSync(manifest, JSON.stringify({name: target, version: '1.11.0'}));
  assert.throws(() => plan(name), /installed direct dependency/);
});

test('App bindings pin the exact local source and validate native link names before building', t => {
  const {root, name, plugin, plan} = fixture(t);
  const path = join(plugin, 'package.json');
  const spec = json(path);
  const binding = {source: 'src/Native.tsx', sha256: digest('original'), replacement: 'adapter.js'};
  const app = {...spec.unikitRustra, scope: 'app', target: 'Gallery', appBinding: binding, linuxLibraries: ['opus']};
  const save = (...items) => writeFileSync(path, JSON.stringify({...spec, unikitRustra: items}));
  writeFileSync(join(root, 'package.json'), JSON.stringify({name: 'Gallery', version: '1.11.0', dependencies: {[name]: '*'}}));
  mkdirSync(join(root, 'src'));
  const original = join(root, binding.source);
  writeFileSync(original, 'original');
  symlinkSync(original, join(root, 'src/link.ts'));
  save({...app, target: 'Other'}, app);
  assert.equal(plan().rustraPlugins[0].bindings, undefined);
  const selected = plan(name);
  assert.deepEqual(selected.rustraPlugins[0].bindings, [{path: original, sha256: binding.sha256, replacement: join(plugin, 'adapter.js')}]);
  generateRustraCrate({...selected, pluginDir: join(root, 'build')});
  assert.equal(readFileSync(join(root, 'build/crate/linux-libraries'), 'utf8'), 'opus');
  save(app, app);
  assert.throws(() => plan(name), /exactly one/);
  for (const source of ['src/link.ts', 'src/../src/Native.tsx', 'src/node_modules/foo.js', 'index.js']) {
    save({...app, appBinding: {...binding, source}});
    assert.throws(() => plan(name), /app binding/);
  }
  save({...app, appBinding: [binding, binding]});
  assert.throws(() => plan(name), /duplicate app binding/);
  for (const lib of ['-lfoo', 'a;bad', '../bad', 'foo bar', '$<CONFIG>']) {
    save({...app, linuxLibraries: [lib]});
    assert.throws(() => plan(name), /invalid Linux link/);
  }
  save(app);
  writeFileSync(original, 'changed');
  assert.throws(() => plan(name), /unexpected or duplicate/);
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

test('Rustra plugin metadata supports darwin-arm64, darwin-x64 and win32-x64 targets with platform link validation', t => {
  const {root, name, plugin} = fixture(t);
  const path = join(plugin, 'package.json');
  const spec = json(path);
  writeFileSync(path, JSON.stringify({
    ...spec,
    unikitRustra: {
      ...spec.unikitRustra,
      platforms: ['linux-x64', 'darwin-arm64', 'darwin-x64', 'win32-x64'],
      macosFrameworks: ['Metal', 'CoreVideo'],
      windowsLibraries: ['d3d11', 'dxgi'],
    },
  }));
  const macArm = {root, platform: 'macos', arch: 'arm64', nativePackages: nativePackages(root, 'macos', 'hermes-fabric')};
  rustraPlugins(macArm, [name]);
  assert.equal(macArm.rustraPlugins[0].status, 'selected');
  generateRustraCrate({...macArm, pluginDir: join(root, 'build-mac-arm')});
  assert.equal(readFileSync(join(root, 'build-mac-arm/crate/macos-frameworks'), 'utf8'), 'Metal;CoreVideo');

  const macX64 = {root, platform: 'macos', arch: 'x64', nativePackages: nativePackages(root, 'macos', 'hermes-fabric')};
  rustraPlugins(macX64, [name]);
  assert.equal(macX64.rustraPlugins[0].status, 'selected');
  assert.notEqual(macArm.pluginKey, macX64.pluginKey);

  const win = {root, platform: 'windows', arch: 'x64', nativePackages: nativePackages(root, 'windows', 'hermes-fabric')};
  rustraPlugins(win, [name]);
  assert.equal(win.rustraPlugins[0].status, 'selected');
  assert.notEqual(macArm.pluginKey, win.pluginKey);
  generateRustraCrate({...win, pluginDir: join(root, 'build-win')});
  assert.equal(readFileSync(join(root, 'build-win/crate/windows-libraries'), 'utf8'), 'd3d11;dxgi');

  writeFileSync(path, JSON.stringify({
    ...spec,
    unikitRustra: {...spec.unikitRustra, platforms: ['darwin-arm64'], macosFrameworks: ['-framework Bad']},
  }));
  assert.throws(() => rustraPlugins({root, platform: 'macos', arch: 'arm64', nativePackages: []}, [name]), /invalid macOS frameworks/);
});
