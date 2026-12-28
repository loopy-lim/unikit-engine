import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';
import {digest, json} from '../../src/project.mjs';

if (process.platform !== 'darwin') throw new Error('Requires macOS');
const template = resolve(process.argv[2] ?? '.build/HelloWorld');
assert.equal(json(join(template, 'app.json')).name, 'HelloWorld');
const pkg = json('package.json');
const archive = resolve(process.argv[4] ?? `.build/macos/unikit-bridge-engine-${pkg.version}.tgz`);
if (!existsSync(archive)) throw new Error('Run npm run pack:macos first');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'unikit-install-')));
const project = join(root, 'Fresh App');
const watcher = join(root, 'watch-window');
const dist = join(project, 'dist');
const bundle = join(dist, 'HelloWorld.app');
const dmg = join(dist, 'HelloWorld.dmg');
const mount = join(root, 'mount');
const applications = join(homedir(), 'Applications');
mkdirSync(applications, {recursive: true});
const install = mkdtempSync(join(applications, 'UniKit Check '));
const installed = join(install, 'HelloWorld.app');
const env = {...process.env, PATH: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`};
const exec = (command, args, options) => execFileSync(command, args, {cwd: project, env, encoding: 'utf8', timeout: 120000, ...options});
const cli = (...args) => exec('npx', ['--offline', 'unikit-engine', ...args]);
const executable = app => join(app, 'Contents', 'MacOS', 'rn-host');

async function launch(command, args, host, options = {}) {
  const child = spawn(command, args, {cwd: project, env, stdio: 'inherit', timeout: 30000, ...options});
  const exit = once(child, 'close');
  try {
    exec(watcher, [host], {cwd: root, stdio: 'inherit', timeout: 20000});
    assert.deepEqual(await exit, [0, null]);
  } finally {
    if (child.exitCode === null) child.kill();
  }
}

try {
  cpSync(template, project, {recursive: true, filter: path => !['node_modules', 'dist', '.git'].includes(basename(path))});
  exec('/usr/bin/swiftc', [resolve('test/macos/installed.swift'), '-o', watcher], {env: process.env});
  const flags = ['--ignore-scripts', '--no-package-lock', '--no-audit', '--no-fund'];
  exec('npm', ['install', '--prefer-offline', ...flags], {stdio: 'inherit'});
  exec('npm', ['install', '--offline', '-D', ...flags, archive], {stdio: 'inherit'});
  const info = JSON.parse(cli('doctor', '--platform', 'macos'));
  const {host} = info;
  assert.equal(info.platform, 'macos');
  assert.equal(info.engine, 'hermes-rustra');
  assert.equal(host, join(project, 'node_modules/@unikit-bridge/engine/prebuilt/MacOS/rn-host'));
  assert.deepEqual(JSON.parse(exec('npx', ['--offline', 'unikit-desktop', 'doctor'])), info);
  const sources = ['package.json', 'app.json', 'index.js', 'metro.config.js', 'babel.config.js'];
  const hashes = () => sources.map(file => digest(readFileSync(join(project, file))));
  const beforeLaunch = hashes();
  await launch('npx', ['--offline', 'unikit-engine'], host);
  assert.deepEqual(hashes(), beforeLaunch);
  cli('build');
  assert.equal(readFileSync(join(bundle, 'Contents/Resources/app.bundle.hbc')).readUInt32LE(8), 99);
  assert.ok(!existsSync(join(bundle, 'Contents/Resources/app.bundle.js')));
  await launch('npx', ['--offline', 'unikit-engine', 'run'], executable(bundle));
  const before = digest(readFileSync(executable(bundle)));
  writeFileSync(join(project, 'bad.js'), 'import "./missing-module-for-install-test";');
  assert.throws(() => cli('build', '--entry', 'bad.js'), /missing-module-for-install-test/);
  assert.equal(digest(readFileSync(executable(bundle))), before);
  assert.throws(() => cli('build', '--app', '../escape'), /Invalid macOS app name/);
  writeFileSync(dmg, 'unmanaged');
  assert.throws(() => cli('package'), /unmanaged disk image/);
  assert.equal(readFileSync(dmg, 'utf8'), 'unmanaged');
  rmSync(dmg);
  cli('package');
  assert.equal(readFileSync(`${dmg}.sha256`, 'utf8').trim(), digest(readFileSync(dmg)));
  exec('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, dmg]);
  try {
    assert.equal(realpathSync(join(mount, 'Applications')), '/Applications');
    exec('/usr/bin/ditto', [join(mount, 'HelloWorld.app'), installed]);
  } finally {
    exec('/usr/bin/hdiutil', ['detach', mount]);
  }
  exec('/usr/bin/codesign', ['--verify', '--strict', '--deep', installed]);
  const libs = join(installed, 'Contents', 'Frameworks');
  const files = readdirSync(libs).map(file => join(libs, file));
  const links = exec('/usr/bin/otool', ['-L', executable(installed), ...files]);
  for (const [, path] of links.matchAll(/^\t(.+) \(compatibility version/gm)) {
    if (path.startsWith('/usr/lib/') || path.startsWith('/System/Library/')) continue;
    assert.match(path, /^@(?:loader_path|executable_path\/\.\.\/Frameworks)\/[^/]+\.dylib$/);
    assert.ok(files.includes(join(libs, basename(path))));
  }
  renameSync(project, join(root, 'moved'));
  await launch('/usr/bin/open', ['-n', '-W', installed], executable(installed), {
    cwd: root, env: {HOME: homedir(), PATH: '/usr/bin:/bin'},
  });
  if (process.argv[3]) cpSync(join(root, 'moved', 'dist'), resolve(process.argv[3]), {recursive: true, force: false, errorOnExist: true});
  console.log(`NPM_INSTALL ZERO_CONFIG_DEV BUILD RUN FAILED_BUILD_PRESERVED DMG_INSTALL SIGNATURE RELOCATED_LIBS=${files.length} LAUNCHSERVICES OK`);
} finally {
  rmSync(install, {recursive: true, force: true});
  if (!existsSync(mount)) rmSync(root, {recursive: true, force: true});
}
