import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const builder = fileURLToPath(new URL('../src/linux-installer.mjs', import.meta.url));
const skip = process.platform !== 'linux' || process.arch !== 'x64' || process.getuid() === 0;
const id = 'dev.example.demo';
const members = {skia: ['unikit-skia'], clay: ['unikit-fabric', 'unikit-hermes', 'clay-sdk/lib/liblynx.so', 'clay-sdk/data/icudtl.dat']};
const manifest = engine => ({id, files: ['start', 'app.bundle.js', 'init.js', ...members[engine]].sort(), app: 'Demo 앱', arch: 'x64',
  target: 'linux', packaging: true, engine, runtime: 'hermes-fabric'});

function fixture(t, engine = 'clay') {
  const info = manifest(engine);
  const home = mkdtempSync(join(tmpdir(), 'unikit test '));
  t.after(() => rmSync(home, {recursive: true, force: true}));
  const base = join(home, 'share');
  const source = join(home, 'package');
  const installer = join(home, 'app.run');
  const current = join(base, 'unikit-apps', id);
  const menu = join(base, 'applications', `unikit-${id}.desktop`);
  const env = {HOME: home, XDG_DATA_HOME: base, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8'};
  function run(command, ...args) {
    const result = spawnSync(command, args, {env, cwd: home, encoding: 'utf8'});
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  function put(name, content) {
    const path = join(source, name);
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(path, content);
  }
  put('runtime.json', JSON.stringify(info));
  put('start', '#!/bin/sh\necho first\n');
  for (const file of info.files) if (file !== 'start') put(file, file);
  const build = () => run(process.execPath, builder, source, '--output', installer);
  return {base, home, source, installer, current, menu, run, put, build, info};
}

for (const engine of Object.keys(members)) {
  test(`rejects stray files and symlinked ancestors before writing (${engine})`, {skip}, t => {
    const {source, base, home, installer, run, put, build} = fixture(t, engine);
    put('assets/.env', 'unrelated');
    assert.throws(build, /inventory mismatch/);
    rmSync(join(source, 'assets'), {recursive: true});
    build();
    symlinkSync(home, base);
    assert.throws(() => run(installer), /Unsafe installation directory/);
    assert.ok(!existsSync(join(home, 'unikit-apps')));
  });

  test(`repairs only the managed desktop link after interrupted installation (${engine})`, {skip}, t => {
    const {installer, current, menu, build, run} = fixture(t, engine);
    build();
    mkdirSync(dirname(menu), {recursive: true});
    symlinkSync(join(current, 'menu.desktop'), menu);
    run(installer);
    assert.equal(run(join(current, 'start')), 'first\n');
    run(installer, '--uninstall');
    symlinkSync(join(current, 'menu.desktop'), menu);
    run(installer, '--uninstall');
    assert.throws(() => readlinkSync(menu), {code: 'ENOENT'});
  });

  test(`per-user installer switches releases, maintains desktop entry and preserves storage (${engine})`, {skip}, t => {
    const {base, installer, current, menu, run, put, build} = fixture(t, engine);
    build();
    assert.throws(build, /File exists/);
    run(installer);
    const first = readlinkSync(current);
    assert.equal(run(join(current, 'start')), 'first\n');
    assert.ok(readFileSync(menu, 'utf8').includes(`Name=Demo 앱\nExec="${current}/start"\n`));
    for (const file of members[engine].filter(name => !name.startsWith('clay-sdk/'))) {
      assert.equal(readFileSync(join(current, file), 'utf8'), file, `${file} is installed`);
      assert.equal(statSync(join(current, file)).mode & 0o777, 0o700, `${file} is executable`);
    }
    const storage = join(base, 'unikit-desktop', id, 'storage.sqlite');
    mkdirSync(dirname(storage), {recursive: true});
    writeFileSync(storage, 'user data');
    rmSync(installer);
    put('start', '#!/bin/sh\necho second\n');
    build();
    const bytes = readFileSync(installer);
    const corrupt = Buffer.from(bytes);
    corrupt[corrupt.length - 32] ^= 1;
    writeFileSync(installer, corrupt);
    assert.throws(() => run(installer), /checksum mismatch/);
    assert.equal(readlinkSync(current), first);
    writeFileSync(installer, bytes);
    run(installer);
    assert.notEqual(readlinkSync(current), first);
    assert.ok(!existsSync(join(dirname(current), first)));
    assert.equal(run(join(current, 'start')), 'second\n');
    run(installer, '--uninstall');
    run(installer, '--uninstall');
    for (const link of [menu, current]) assert.throws(() => readlinkSync(link), {code: 'ENOENT'});
    assert.equal(readFileSync(storage, 'utf8'), 'user data');
  });

  test(`builder rejects incompatible metadata, desktop injection and symlinks (${engine})`, {skip}, t => {
    const {source, installer, put, build, info} = fixture(t, engine);
    for (const bad of [{id: '../x'}, {app: 'Demo\nExec=other'}, {runtime: 'node'}, {packaging: false}, {engine: 'rust'}, {engine: undefined}, {engine: ['skia']}]) {
      put('runtime.json', JSON.stringify({...info, ...bad}));
      assert.throws(build, /Invalid application|Expected a packaged/);
      assert.ok(!existsSync(installer));
    }
    put('runtime.json', JSON.stringify(info));
    symlinkSync('../outside', join(source, 'asset'));
    assert.throws(build, /Unsupported package file/);
  });

  test(`installer refuses foreign desktop entries and redirected releases (${engine})`, {skip}, t => {
    const {home, installer, current, menu, run, build} = fixture(t, engine);
    build();
    mkdirSync(dirname(menu), {recursive: true});
    writeFileSync(menu, 'foreign');
    assert.throws(() => run(installer), /Desktop entry already exists/);
    assert.equal(readFileSync(menu, 'utf8'), 'foreign');
    rmSync(menu);
    symlinkSync(home, current);
    assert.throws(() => run(installer, '--uninstall'), /Not a managed installation/);
    assert.equal(readlinkSync(current), home);
  });
}

test('builder requires exactly the members of the declared engine', {skip}, t => {
  const other = engine => Object.keys(members).find(name => name !== engine);
  for (const engine of Object.keys(members)) {
    const {source, installer, put, build, info} = fixture(t, engine);
    for (const file of members[engine]) {
      put('runtime.json', JSON.stringify({...info, files: info.files.filter(name => name !== file)}));
      rmSync(join(source, file));
      assert.throws(build, /Incomplete Hermes Fabric package/);
      put(file, file);
      assert.ok(!existsSync(installer));
    }
    put('runtime.json', JSON.stringify({...info, engine: other(engine)}));
    assert.throws(build, /Incomplete Hermes Fabric package/);
    put('runtime.json', JSON.stringify(info));
    build();
    assert.ok(existsSync(installer));
  }
});

test('installer preserves executable bit on validated sidecar executables', {skip}, t => {
  const {installer, current, run, put, build, info} = fixture(t, 'skia');
  put('sidecar-daemon', '#!/bin/sh\necho sidecar\n');
  const nextInfo = {
    ...info,
    files: [...info.files, 'sidecar-daemon'].sort(),
    executables: ['sidecar-daemon'],
  };
  put('runtime.json', JSON.stringify(nextInfo));
  build();
  run(installer);
  assert.equal(statSync(join(current, 'sidecar-daemon')).mode & 0o777, 0o700);
  assert.equal(run(join(current, 'sidecar-daemon')), 'sidecar\n');
  run(installer, '--uninstall');
  rmSync(installer);
  put('runtime.json', JSON.stringify({...nextInfo, executables: ['../escape']}));
  assert.throws(build, /Invalid package executables/);
});
