import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { digest, inside, project, resolveEntry, resolveHost } from '../src/project.mjs';
import { validPackageId } from '../src/package.mjs';
import { linkEnvironment, linkTarget, listenScheme } from '../src/linking.mjs';
import { appFonts, assetResponse, hostEnvironment, launchWindows, mergeFonts, run, stageAssets, transformVersion } from '../src/runtime.mjs';
import { runRust, watchBundle } from '../src/rust.mjs';

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'unikit-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const cli = fileURLToPath(new URL('../bin/unikit-desktop.mjs', import.meta.url));
const linuxOnly = process.platform === 'linux' ? {} : {skip: 'Linux C++ host CLI'};

test('engine CLI keeps the desktop alias and checks platform before reading the app', t => {
  const root = temporary(t);
  const engine = fileURLToPath(new URL('../bin/unikit-engine.mjs', import.meta.url));
  for (const [file, name] of [[engine, 'unikit-engine'], [cli, 'unikit-desktop']]) {
    const help = spawnSync(file, ['--help'], { encoding: 'utf8' });
    assert.equal(help.status, 0);
    assert.ok(help.stdout.startsWith(`${name} `));
    assert.match(help.stdout, /--platform macos\|linux/);
    assert.match(help.stdout, /Skia: default on Linux x64 in the source checkout\n/);
    assert.match(help.stdout, /Clay: default in the source checkout on macOS arm64\/x64 and Windows x64; --engine clay selects it on Linux x64\n/);
    assert.match(help.stdout, /--rustra-plugin PACKAGE\[,PACKAGE\.\.\.\] enables trusted installed plugins on Linux x64 Skia and Clay/);
    assert.match(help.stdout, /--engine legacy/);
    assert.match(spawnSync(file, ['dev', '--help'], { encoding: 'utf8' }).stdout, /--engine skia\|clay\|rust\|legacy/, name);
  }
  const native = process.platform === 'darwin' ? 'macos' : 'linux';
  for (const [flags, pattern] of [
    [['--platform', 'ios'], /desktop-only/],
    [['--platform', 'windows'], process.platform === 'win32' ? /package.json/ : /requires a matching desktop host/],
    [['--platform', 'android'], /desktop-only/],
    [['--platform', 'unknown'], /Unsupported platform/],
    [['--platform', native === 'linux' ? 'macos' : 'linux'], /requires a .* host/],
    [['--platform', native, '--platform', native], /--platform macos\|linux/],
    [['--platform', native], /package.json/],
  ]) {
    const result = spawnSync(engine, ['doctor', root, ...flags], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^unikit-engine: /);
    assert.match(result.stderr, pattern);
  }
});

test('zero-config defaults to dev and accepts explicit project paths without treating typos as commands', t => {
  const engine = fileURLToPath(new URL('../bin/unikit-engine.mjs', import.meta.url));
  const cwd = temporary(t);
  const dir = join(cwd, 'My App');
  mkdirSync(dir);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'Example' }));
  for (const [args, folder] of [[[], dir], [['.'], dir], [['./My App'], cwd], [[dir], cwd], [['dev', dir], cwd]]) {
    const result = spawnSync(engine, args, { cwd: folder, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Missing entry index/);
  }
  assert.match(spawnSync(engine, ['buid'], { cwd, encoding: 'utf8' }).stderr, /doctor\|build/);
  assert.match(spawnSync(engine, [], { cwd, encoding: 'utf8' }).stderr, /No package.json/);
});

test('app name uses explicit override, then app.json, then package name if app.json is absent', t => {
  const { root } = desktop(t);
  assert.equal(project(root).app, 'Sample');
  rmSync(join(root, 'app.json'));
  assert.equal(project(root).app, 'sample');
  assert.equal(project(root, { app: 'Custom' }).app, 'Custom');
  writeFileSync(join(root, 'app.json'), '{');
  assert.throws(() => project(root), SyntaxError);
});

test('invalid command and missing project fail before launching the host', t => {
  const root = temporary(t);
  for (const [cmd, pattern] of [['deploy', /doctor\|build/], ['doctor', /package.json/]]) {
    const result = spawnSync(cli, [cmd, root], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, pattern);
  }
});

test('initial URL environment is explicit and never inherited', () => {
  assert.deepEqual(hostEnvironment({ FB_INITIAL_URL: 'inherited' }), {});
  assert.deepEqual(hostEnvironment({}, 'demo://open'), { FB_INITIAL_URL: 'demo://open' });
});

test('initial URL is launch-only, rejects invalid inputs without echoing them', linuxOnly, t => {
  const root = temporary(t);
  for (const command of ['doctor', 'build']) {
    const result = spawnSync(cli, [command, root, '--url', 'app://launch'], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /dev\|run: --url/);
  }
  for (const url of ['opaque', 'file:///home/private', 'data:text/html,private', 'JaVaScript:private',
    'https://name:private@example.org', 'myapp://hello\nprivate', 'demo://bad%zz', 'app:' + 'x'.repeat(8192)]) {
    const result = spawnSync(cli, ['run', root, '--url', url], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), 'unikit-desktop: Invalid initial URL');
  }
});

test('package ID is a lowercase reverse-domain name with bounded labels', () => {
  for (const id of ['dev.example', 'dev.example.note-pad', `${'a'.repeat(63)}.notes`]) assert.ok(validPackageId(id));
  for (const id of ['app', '.bad', 'dev..test', 'dev.a-', 'a.-b', '../db', 'dev.APP', 'dev.a\n',
    `dev.${'x'.repeat(64)}`, 'ab.'.repeat(85) + 'c']) assert.ok(!validPackageId(id));
});

test('package requires one stable ID and destination and cannot grant launch permissions', linuxOnly, t => {
  const dir = temporary(t);
  const id = ['--id', 'org.example.app'];
  const output = ['--output', join(dir, 'new')];
  for (const args of [['package', ...id], ['package', ...output], ['build', ...id, ...output], ['run', ...output],
    ...[id, output, ['--allow-notifications'], ['--listen-urls', 'test'], ['--windows', '1'], ['--url', 'test://app'],
      ['--aot']].map(extra => ['package', ...id, ...output, ...extra])]) {
    const result = spawnSync(cli, [...args, '--engine', 'legacy', dir], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /package: --id ID --output DIR/);
  }
  assert.ok(!existsSync(output[1]));
});

test('cross-packaging requires an explicit matching Linux runtime and never changes launch targets', linuxOnly, t => {
  const { root, invoke, env } = desktop(t);
  const foreign = process.arch === 'x64' ? 'arm64' : 'x64';
  const target = ['--target', `linux-${foreign}`];
  const dest = join(temporary(t), 'Release');
  const pack = ['package', root, '--id', 'dev.example.notes', '--output', dest];
  for (const args of [['dev', root], ['run', root], ['doctor', root], ['build', root], ['link', root],
    [...pack, ...target], [...pack, '--target', 'darwin-arm64']]) {
    const result = invoke([...args, ...target]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--target linux-x64\|linux-arm64/);
    assert.deepEqual(result.calls, []);
  }
  assert.match(invoke([...pack, '--target', 'windows-x64']).stderr, /--target/);
  for (const host of ['', env.UNIKIT_DESKTOP_HOST, process.execPath]) {
    const result = invoke([...pack, ...target], { env: { UNIKIT_DESKTOP_HOST: host } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`Linux ${foreign} host`));
    assert.deepEqual(result.calls, []);
  }
  assert.ok(!existsSync(dest));
});

test('missing explicit host fails without falling back to a PoC executable', linuxOnly, t => {
  const target = join(temporary(t), 'rn-host');
  assert.throws(() => resolveHost({ UNIKIT_DESKTOP_HOST: target }), /Missing runtime: .*UNIKIT_DESKTOP_HOST/);
});

test('doctor rejects foreign, truncated and non-64-bit Linux ELF hosts', linuxOnly, t => {
  const { root, invoke } = desktop(t);
  const target = join(temporary(t), 'rn-host');
  const executable = readFileSync('/usr/bin/true');
  const native = executable.readUInt16LE(18);
  const size = executable.length;
  for (const [length, bits, order, machine] of [[size, 2, 1, native === 62 ? 183 : 62], [20, 2, 1, native],
    [64, 2, 1, native], [size, 1, 1, native], [size, 2, 2, native]]) {
    const header = Buffer.from(executable);
    header[4] = bits;
    header[5] = order;
    header.writeUInt16LE(machine, 18);
    writeFileSync(target, header.subarray(0, length), { mode: 0o755 });
    const result = invoke(['doctor', root], { env: { UNIKIT_DESKTOP_HOST: target } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Expected a Linux .* host/);
    assert.deepEqual(result.calls, []);
  }
  writeFileSync(target, executable);
  chmodSync(target, 0o111);
  assert.equal(spawnSync(target).status, 0);
  assert.equal(resolveHost({ UNIKIT_DESKTOP_HOST: target }), target);
  assert.ok(resolveHost({ UNIKIT_DESKTOP_HOST: process.execPath }));
});

test('project-relative entry cannot escape its root', () => {
  assert.equal(inside('/app', '/app/src/index.js'), 'src/index.js');
  assert.throws(() => inside('/app', '/app-other/index.js'), /outside/);
});

test('empty main, directory, platform and explicit entries', t => {
  const root = temporary(t);
  mkdirSync(join(root, 'src'));
  for (const name of ['index.ios.tsx', 'src/index.native.js', 'src/index.js']) writeFileSync(join(root, name), '');
  assert.equal(resolveEntry(root, ''), 'index.ios.tsx');
  assert.equal(resolveEntry(root, 'index'), 'index.ios.tsx');
  assert.equal(resolveEntry(root, 'src'), 'src/index.native.js');
  assert.equal(resolveEntry(root, 'src/index'), 'src/index.native.js');
  assert.equal(resolveEntry(root, 'src', 'src/index.js'), 'src/index.js');
  assert.throws(() => resolveEntry(root, 'other'), /Missing entry/);
});

test('pass font overrides without passing test controls or storage paths', () => {
  const safe = { PATH: '/usr/bin', FB_FONT: '/fonts/main.ttf', FB_CJK_FONT: '/fonts/ko.ttc' };
  assert.deepEqual(hostEnvironment({ ...safe, FB_STORAGE_PATH: '/other', FB_TRACE_MOUNT: '1', FB_DRM_DEVICE: '/dev/null' }), safe);
});

test('Metro isolates project transforms and invalidates changed Babel plugins', t => {
  const root = temporary(t);
  const initial = transformVersion(root, '1');
  assert.equal(transformVersion(root, '1'), initial);
  assert.notEqual(transformVersion(temporary(t), '1'), initial);
  assert.notEqual(transformVersion(root, '2'), initial);
  const file = join(root, 'babel.config.js');
  writeFileSync(file, 'module.exports = {plugins: []};');
  const plain = transformVersion(root, '1');
  assert.notEqual(plain, initial);
  writeFileSync(file, "module.exports = {plugins: ['react-native-worklets/plugin']};");
  assert.notEqual(transformVersion(root, '1'), plain);
  rmSync(file);
  assert.equal(transformVersion(root, '1'), initial);
  for (const name of ['babel.config.mjs', '.babelrc.mjs', 'babel.config.cts', 'babel.config.ts', 'babel.config.mts', '.babelrc.cts']) {
    const path = join(root, name);
    writeFileSync(path, 'export default {};');
    assert.notEqual(transformVersion(root, '1'), initial, name);
    rmSync(path);
  }
});

test('Metro first match for equal scales, preserving scaled names', t => {
  const root = temporary(t);
  const files = ['a.png', 'a@1x.png', 'a@2x.png'].map(name => join(root, name));
  files.forEach((file, i) => writeFileSync(file, String(i)));
  const asset = { type: 'png', httpServerLocation: '/assets/icons', name: 'a', scales: [1, 1, 2], files };
  assert.equal(stageAssets(root, [asset]), 2);
  assert.equal(readFileSync(join(root, 'assets/icons/a.png'), 'utf8'), '0');
  assert.equal(readFileSync(join(root, 'assets/icons/a@2x.png'), 'utf8'), '2');
  assert.throws(() => stageAssets(root, [{ ...asset, httpServerLocation: '/assets/../outside' }]), /location/);
  for (const type of ['bmp', 'svg']) {
    assert.throws(() => stageAssets(root, [{ ...asset, type }]), /Unsupported asset/);
  }
  for (const type of ['jpg', 'jpeg', 'webp', 'gif']) {
    assert.equal(stageAssets(root, [{ ...asset, type }]), 2);
    assert.equal(readFileSync(join(root, `assets/icons/a@2x.${type}`), 'utf8'), '2');
  }
  for (const type of ['../jpg', '../webp']) {
    assert.throws(() => stageAssets(root, [{ ...asset, type }]), /Unsupported asset/);
  }
  const scaled = { type: 'webp', httpServerLocation: '/assets/icons', name: 'w', scales: [2], files: [join(root, 'a@2x.png')] };
  assert.equal(stageAssets(root, [scaled]), 1);
  assert.equal(readFileSync(join(root, 'assets/icons/w@2x.webp'), 'utf8'), '2');
  assert.throws(() => stageAssets(root, [scaled]), /EEXIST/);
});

const font = (type, file) => ({ type, httpServerLocation: '/assets/src/fonts', name: basename(file, `.${type}`), scales: [1], files: [file] });
const sparse = (file, size) => { writeFileSync(file, ''); truncateSync(file, size); };

test('Metro ttf and otf assets stage within native limits before any copy', t => {
  const root = temporary(t);
  const files = ['Face.ttf', 'Face.otf', 'huge.ttf', 'link.ttf', 'dir.ttf'].map(name => join(root, name));
  writeFileSync(files[0], '0');
  writeFileSync(files[1], '1');
  sparse(files[2], 16 * 1024 * 1024 + 1);
  symlinkSync(files[0], files[3]);
  mkdirSync(files[4]);
  assert.equal(stageAssets(root, [font('ttf', files[0]), font('otf', files[1])]), 2);
  assert.equal(readFileSync(join(root, 'assets/src/fonts/Face.ttf'), 'utf8'), '0');
  assert.equal(readFileSync(join(root, 'assets/src/fonts/Face.otf'), 'utf8'), '1');
  assert.throws(() => stageAssets(root, [font('ttf', files[0])]), /EEXIST/);
  for (const [file, pattern] of [[files[2], /Font too large/], [files[3], /Unsupported font source/], [files[4], /Unsupported font source/]]) {
    assert.throws(() => stageAssets(join(root, 'bad'), [font('ttf', file)]), pattern);
  }
  assert.equal(stageAssets(join(root, 'bad'), [font('ttf', files[0])]), 1);
  mkdirSync(join(root, 'many'));
  const tiny = Array.from({ length: 129 }, (_, i) => join(root, 'many', `f${i}.ttf`));
  tiny.forEach(file => writeFileSync(file, 'x'));
  assert.equal(stageAssets(join(root, 'limit'), tiny.slice(0, 128).map(file => font('ttf', file))), 128);
  rmSync(join(root, 'limit'), { recursive: true });
  assert.throws(() => stageAssets(join(root, 'limit'), tiny.map(file => font('ttf', file))), /Too many fonts/);
  const wide = Array.from({ length: 5 }, (_, i) => join(root, 'many', `w${i}.ttf`));
  wide.forEach(file => sparse(file, 14 * 1024 * 1024));
  assert.throws(() => stageAssets(join(root, 'limit'), wide.map(file => font('ttf', file))), /Fonts exceed/);
  assert.equal(existsSync(join(root, 'limit')), false);
});

test('app-root assets/fonts lists flat regular ttf and otf files, rejecting symlinks', t => {
  const root = temporary(t);
  assert.deepEqual(appFonts(root), []);
  const fonts = join(root, 'assets', 'fonts');
  mkdirSync(join(fonts, 'nested'), { recursive: true });
  for (const name of ['a.ttf', 'B.OTF', 'c.woff', 'd.ttc']) writeFileSync(join(fonts, name), name);
  writeFileSync(join(fonts, 'nested', 'e.ttf'), 'nested');
  for (const [target, link] of [['a.ttf', 'link.ttf'], ['nowhere', 'dangling.otf']]) symlinkSync(join(fonts, target), join(fonts, link));
  assert.throws(() => appFonts(root), /Unsupported font source/);
  rmSync(join(fonts, 'link.ttf'));
  assert.throws(() => appFonts(root), /Unsupported font source/);
  rmSync(join(fonts, 'dangling.otf'));
  const listed = appFonts(root);
  assert.deepEqual(listed.map(({ type, name, files, scales, httpServerLocation, hash }) => [type, name, files, scales, httpServerLocation, hash]), [
    ['otf', 'B', [join(fonts, 'B.OTF')], [1], '/assets/fonts', digest('B.OTF')],
    ['ttf', 'a', [join(fonts, 'a.ttf')], [1], '/assets/fonts', digest('a.ttf')],
  ]);
  const shared = temporary(t);
  for (const name of ['fonts', 'pkg']) {
    mkdirSync(join(shared, name, 'fonts'), { recursive: true });
    writeFileSync(join(shared, name, 'fonts', 'Shared.ttf'), name);
  }
  const nested = temporary(t);
  mkdirSync(join(nested, 'assets'));
  symlinkSync(join(shared, 'fonts'), join(nested, 'assets', 'fonts'));
  assert.throws(() => appFonts(nested), /Unsupported fonts directory: .*assets\/fonts$/);
  const linked = temporary(t);
  symlinkSync(join(shared, 'pkg'), join(linked, 'assets'));
  assert.throws(() => appFonts(linked), /Unsupported fonts directory: .*\/assets$/);
  const dangling = temporary(t);
  mkdirSync(join(dangling, 'assets'));
  symlinkSync(join(root, 'missing'), join(dangling, 'assets', 'fonts'));
  assert.deepEqual(appFonts(dangling), []);
  const required = font('ttf', join(fonts, 'a.ttf'));
  required.httpServerLocation = '/assets/assets/fonts';
  const list = [required];
  assert.equal(mergeFonts(list, []), list);
  const out = temporary(t);
  assert.equal(stageAssets(out, mergeFonts(list, listed)), 2);
  assert.equal(readFileSync(join(out, 'assets/assets/fonts/a.ttf'), 'utf8'), 'a.ttf');
  assert.equal(readFileSync(join(out, 'assets/fonts/B.otf'), 'utf8'), 'B.OTF');
  const clash = { ...font('otf', join(fonts, 'c.woff')), name: 'B' };
  clash.httpServerLocation = '/assets/fonts';
  assert.throws(() => stageAssets(temporary(t), mergeFonts([clash], listed)), /Duplicate asset/);
  const heavy = temporary(t);
  mkdirSync(join(heavy, 'assets', 'fonts'), { recursive: true });
  const unreadable = join(heavy, 'assets', 'fonts', 'a.ttf');
  writeFileSync(unreadable, 'x');
  chmodSync(unreadable, 0o000);
  for (let i = 0; i < 5; i++) sparse(join(heavy, 'assets', 'fonts', `w${i}.ttf`), 14 * 1024 * 1024);
  assert.throws(() => appFonts(heavy), /Fonts exceed/);
});

test('dev asset responses append app fonts that Metro did not collect', t => {
  const root = temporary(t);
  mkdirSync(join(root, 'assets', 'fonts'), { recursive: true });
  for (const name of ['Solo.ttf', 'Used.ttf']) writeFileSync(join(root, 'assets', 'fonts', name), name);
  const used = { ...font('ttf', join(root, 'assets', 'fonts', 'Used.ttf')), hash: 'metro' };
  const res = { body: 'unset', end(body) { this.body = body; return this; } };
  assetResponse(res, appFonts(root));
  assert.equal(res.end(JSON.stringify([used])), res);
  assert.deepEqual(JSON.parse(res.body).map(asset => [asset.name, asset.hash]), [['Used', 'metro'], ['Solo', digest('Solo.ttf')]]);
  res.end(JSON.stringify({ type: 'error' }));
  assert.deepEqual(JSON.parse(res.body), { type: 'error' });
  res.end('plain failure');
  assert.equal(res.body, 'plain failure');
});

test('mismatched host or AOT stops before execution', t => {
  const dir = temporary(t);
  const host = join(dir, 'host');
  writeFileSync(host, 'different host');
  writeFileSync(join(dir, 'app.aot'), 'test');
  const p = { app: 'App', entry: 'index.js', cache: tmpdir() };
  for (const [hostHash, aot] of [['wrong', digest('test')], [digest('different host'), 'wrong']]) {
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...p, hostHash, aot }));
    assert.throws(() => run(p, host, dir), /mismatch/);
  }
});

test('project reports a pinned version mismatch before probing setup-env', t => {
  const {root} = desktop(t);
  rmSync(join(root, 'node_modules/react-native/setup-env.js'));
  writeFileSync(join(root, 'node_modules/react-native/package.json'), JSON.stringify({name: 'react-native', version: '0.83.10'}));
  assert.throws(() => project(root), /react-native: expected 0\.89\.1, found 0\.83\.10/);
});

test('listen scheme is one normalized lowercase ASCII scheme', () => {
  assert.deepEqual(['MyApp', 'unikit-1', 'x.y+z-q', 'a'.repeat(63)].map(listenScheme), ['myapp', 'unikit-1', 'x.y+z-q', 'a'.repeat(63)]);
  for (const scheme of ['', 'app:', 'app://', '1app', '-app', '+app', 'a b', 'a\nb', 'a/b', 'a\u0000', 'a'.repeat(64), '\u212aapp', '\u017f', '한국어',
    'file', 'FILE', 'Data', 'javascript', 'Blob']) {
    assert.throws(() => listenScheme(scheme), /^Error: Invalid link scheme$/);
  }
});

test('link environment comes from project identity and is never inherited', () => {
  assert.deepEqual(hostEnvironment({ FB_LINK_TARGET: 'inherited', FB_LINK_SCHEME: 'inherited', FB_INITIAL_URL: 'inherited' }), {});
  const p = { root: '/app', app: 'App', entry: 'index.js' };
  assert.deepEqual(linkEnvironment(p), {});
  assert.deepEqual(linkEnvironment(p, 'app'), { FB_LINK_TARGET: digest(JSON.stringify(['/app', 'App', 'index.js'])), FB_LINK_SCHEME: 'app' });
  for (const other of [{ ...p, root: '/other' }, { ...p, app: 'Other' }, { ...p, entry: 'other.js' }]) assert.notEqual(linkTarget(other), linkTarget(p));
});

const metroStub = `exports.loadConfig = async ({ cwd }, defaults) => ({ ...defaults, projectRoot: cwd, cacheVersion: 'test', watchFolders: [], resolver: {} });
exports.createConnectMiddleware = async () => ({
  middleware: (req, res) => res.end(req.url.split('?')[0].endsWith('.assets') ? '[]' : 'globalThis.bundle = true;'),
  attachHmrServer() {}, end: async () => {},
});
exports.runBuild = async (config, { out }) => { require('node:fs').writeFileSync(out, 'globalThis.bundle = true;'); return { assets: [] }; };`;

const hostStub = `#!${process.execPath}
import { appendFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const outfile = args.find(arg => arg.startsWith('--outfile='));
if (outfile) writeFileSync(outfile.slice(10), 'aot');
const input = args[0] === 'link' || process.env.HOST_STDIN ? readFileSync(0, 'utf8') : null;
if (input !== null && process.env.HOST_LEAK) { process.stdout.write(input); process.stderr.write(input); }
if (process.env.HOST_HOLD) process.on('SIGTERM', () => {});
appendFileSync(process.env.HOST_RECORD, JSON.stringify({ args, cwd: process.cwd(), input, pid: process.pid,
  fb: Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith('FB_'))),
  exposed: !!input && Object.values(process.env).some(value => value.includes(input)) }) + '\\n');
if (process.env.HOST_RESIZE && !process.env.FB_RELOAD_SIZE) {
  const path = process.env.FB_BUNDLE_PATH + '.reload';
  if (process.env.HOST_RESIZE === 'link') symlinkSync(process.env.HOST_TARGET, path);
  else writeFileSync(path, process.env.HOST_RESIZE);
}
const election = process.env.HOST_PARTIAL;
if (election && mkdirSync(election, { recursive: true })) process.exit(71);
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.HOST_SLEEP || 0));
if (election) writeFileSync(election + '/survived', readFileSync(process.env.FB_BUNDLE_PATH));
if (process.env.HOST_HOLD) setTimeout(() => process.exit(1), 15000);
else process.exit(Number(process.env.HOST_EXIT || 0));`;

function desktop(t) {
  const root = temporary(t);
  const write = (path, content) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); };
  write(join(root, 'package.json'), JSON.stringify({ name: 'sample', main: 'index' }));
  write(join(root, 'app.json'), JSON.stringify({ name: 'Sample' }));
  write(join(root, 'index.js'), '');
  write(join(root, 'other.js'), '');
  for (const [name, version] of [['react', '19.3.0'], ['react-native', '0.89.1'], ['metro', '0.88.2'], ['@react-native/metro-config', '0.89.1'], ['metro-runtime', '0.88.2']]) {
    write(join(root, 'node_modules', name, 'package.json'), JSON.stringify({ name, version }));
  }
  write(join(root, 'node_modules', 'react-native', 'setup-env.js'), '');
  write(join(root, 'node_modules', 'metro-runtime', 'modules', 'HMRClient.js'), '');
  write(join(root, 'node_modules', 'metro', 'index.js'), metroStub);
  write(join(root, 'node_modules', '@react-native', 'metro-config', 'index.js'), 'exports.setFrameworkDefaults = () => {};\nexports.getDefaultConfig = () => ({});');
  const home = temporary(t);
  const host = join(home, 'host.mjs');
  const record = join(home, 'record');
  write(host, hostStub);
  chmodSync(host, 0o755);
  const env = { ...process.env, UNIKIT_DESKTOP_HOST: host, HOST_RECORD: record, XDG_CACHE_HOME: join(home, 'cache'), XDG_DATA_HOME: join(home, 'data'),
    FB_LINK_TARGET: 'inherited', FB_LINK_SCHEME: 'inherited', FB_INITIAL_URL: 'inherited', FB_ALLOW_NOTIFICATIONS: '1', FB_RELOAD_SIZE: '777x555', FB_INSPECT: '1' };
  const invoke = (args, options = {}) => {
    const started = Date.now();
    const result = spawnSync(cli, args, { timeout: 20000, ...options, env: { ...env, ...options.env }, encoding: 'utf8' });
    const calls = existsSync(record) ? readFileSync(record, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
    rmSync(record, { force: true });
    return { ...result, calls, elapsed: Date.now() - started };
  };
  return { root, invoke, env, record };
}

const delivered = ({ fb }) => [fb.FB_LINK_TARGET, fb.FB_LINK_SCHEME, fb.FB_INITIAL_URL];

test('inspector is explicit and only available in a single Metro window', linuxOnly, t => {
  const { root, invoke } = desktop(t);
  for (const args of [['doctor'], ['run'], ['build'], ['link'], ['package'], ['dev', '--aot'],
    ['dev', '--windows', '2'], ['dev', '--inspect']]) {
    const result = invoke([...args, root, '--inspect']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--inspect/);
    assert.deepEqual(result.calls, []);
  }
  for (const enabled of [false, true]) {
    const result = invoke(['dev', root, ...(enabled ? ['--inspect'] : [])]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.calls[0].fb.FB_INSPECT, enabled ? '1' : undefined);
  }
});

test('window count is bounded, launch-only and rejects ambiguous URL or notification routing', linuxOnly, t => {
  const { root, invoke } = desktop(t);
  for (const args of [['build'], ['doctor'], ['link', '--url', 'test://private'], ['run', '--windows', '1']]) {
    const result = invoke([...args, root, '--windows', '2']);
    assert.deepEqual([result.status, result.calls], [1, []]);
    assert.match(result.stderr, /dev\|run: --windows/);
    assert.doesNotMatch(result.stderr, /private/);
  }
  for (const value of ['0', '5', '02', '1.5', '', ' 1', '2\n', '1e0', '+1', '2x']) {
    const result = invoke(['dev', root, `--windows=${value}`]);
    assert.deepEqual([result.status, result.calls], [1, []]);
    assert.match(result.stderr, /dev\|run: --windows/);
  }
  for (const mode of [['dev'], ['dev', '--aot'], ['run']]) {
    for (const args of [['--url', 'app://private'], ['--listen-urls', 'app'], ['--allow-notifications']]) {
      const result = invoke([...mode, root, '--windows=2', ...args]);
      assert.deepEqual([result.status, result.calls], [1, []]);
      assert.match(result.stderr, /require a single window/);
      assert.doesNotMatch(result.stderr, /private/);
    }
  }
  const single = invoke(['dev', '--windows', '1', root, '--url', 'app://inbox']);
  assert.deepEqual(single.calls.map(delivered), [[undefined, undefined, 'app://inbox']]);
});

test('independent windows use one Metro session or one validated AOT build without persisting the count', linuxOnly, t => {
  const { root, invoke } = desktop(t);
  const { cache, data } = JSON.parse(invoke(['doctor', root]).stdout);
  const dev = invoke(['dev', root, '--windows', '4']);
  assert.equal(dev.status, 0, dev.stderr);
  assert.equal(dev.calls.length, 4);
  for (const key of ['FB_METRO_URL', 'FB_METRO_KEY']) {
    assert.ok(dev.calls.every(({ fb }) => fb[key] && fb[key] === dev.calls[0].fb[key]));
  }
  assert.equal(new Set(dev.calls.map(({ fb }) => fb.FB_BUNDLE_PATH)).size, 4);
  assert.ok(dev.calls.every(({ fb }) => !existsSync(dirname(fb.FB_BUNDLE_PATH))));
  const built = invoke(['dev', '--aot', root, '--windows=3']);
  assert.equal(built.status, 0, built.stderr);
  assert.equal(built.calls.length, 4);
  assert.equal(built.calls[0].args[0], 'compile');
  assert.deepEqual(built.calls[0].fb, {});
  const dir = JSON.parse(readFileSync(join(cache, 'latest.json'), 'utf8'));
  assert.doesNotMatch(readFileSync(join(dir, 'manifest.json'), 'utf8'), /windows/i);
  const stdin = { input: 'single-window-input', env: { HOST_STDIN: '1' } };
  const cached = invoke(['run', root, '--windows=2'], stdin);
  assert.deepEqual(cached.calls.map(call => call.input), ['', '']);
  const defaultLaunch = invoke(['run', root], stdin);
  assert.deepEqual(defaultLaunch.calls.map(call => call.input), [stdin.input]);
  const aot = [...built.calls.slice(1), ...cached.calls, ...defaultLaunch.calls];
  for (const { args, fb } of aot) {
    assert.deepEqual(args, [`--aot-program-file=${dir}/app.aot`]);
    assert.equal(fb.FB_BUNDLE_PATH, join(dir, 'app.bundle.js'));
    assert.equal(fb.FB_METRO_KEY, undefined);
  }
  for (const call of [...dev.calls, ...aot]) {
    assert.equal(call.fb.FB_ALLOW_NOTIFICATIONS, undefined);
    assert.equal(call.fb.FB_RELOAD_SIZE, undefined);
    assert.deepEqual(delivered(call), [undefined, undefined, undefined]);
    assert.equal(call.fb.FB_STORAGE_PATH, join(data, 'storage.sqlite'));
  }
  const failed = invoke(['run', root, '--windows=2'], { env: { HOST_EXIT: '71' } });
  assert.deepEqual([failed.status, failed.calls.length], [71, 2]);
  writeFileSync(join(dir, 'app.aot'), 'changed');
  const stale = invoke(['run', root, '--windows=2']);
  assert.deepEqual([stale.status, stale.calls], [1, []]);
  assert.match(stale.stderr, /mismatch/);
});

test('Metro replacement sizes are scoped to one reload and malformed or linked markers fail closed', linuxOnly, t => {
  const { root, invoke } = desktop(t);
  const args = ['dev', root];
  const first = invoke(args, { env: { HOST_RESIZE: '620x480' } });
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(first.calls.map(({ fb }) => fb.FB_RELOAD_SIZE), [undefined, '620x480']);
  const next = invoke(args);
  assert.equal(next.status, 0, next.stderr);
  assert.deepEqual(next.calls.map(({ fb }) => fb.FB_RELOAD_SIZE), [undefined]);
  const target = join(temporary(t), 'size');
  writeFileSync(target, '640x440');
  for (const marker of ['link', '0x1', '12x012', '62x48\n', '16384x163840', '12x13x14']) {
    const result = invoke(args, { env: { HOST_RESIZE: marker, HOST_TARGET: target } });
    assert.deepEqual([result.status, result.calls.length], [1, 1]);
    assert.ok(!existsSync(dirname(result.calls[0].fb.FB_BUNDLE_PATH)));
  }
  assert.equal(readFileSync(target, 'utf8'), '640x440');
});

test('multiple failures report the lowest launch slot even when it finishes last', async t => {
  const root = temporary(t);
  const errors = t.mock.method(console, 'error', () => {});
  const second = Promise.withResolvers();
  let slot = 0;
  const result = launchWindows({ windows: 2, root, data: root, app: 'Sample' }, process.execPath, undefined, async start => {
    if (++slot === 1) {
      await second.promise;
      return start(['-e', 'process.exit(5)']);
    }
    try {
      await start(['-e', 'process.exit(71)']);
    } finally {
      second.resolve();
    }
  });
  await assert.rejects(result, { exitCode: 5 });
  assert.deepEqual(errors.mock.calls.map(call => call.arguments[0]), ['Window 2 failed', 'Window 1 failed']);
});

test('a failed window leaves its sibling running and reports its status after both exit', linuxOnly, t => {
  const { root, invoke } = desktop(t);
  const election = join(temporary(t), 'first');
  const result = invoke(['dev', root, '--windows=2'], { env: { HOST_PARTIAL: election, HOST_SLEEP: '250' } });
  assert.equal(result.status, 71);
  assert.equal(result.calls.length, 2);
  assert.match(result.stderr, /Window [12] failed/);
  assert.equal(readFileSync(join(election, 'survived'), 'utf8'), 'globalThis.bundle = true;');
  assert.ok(result.calls.every(({ fb }) => !existsSync(dirname(fb.FB_BUNDLE_PATH))));
});

test('interrupting a window group reaps unresponsive children and clears each development bundle', linuxOnly, async t => {
  const { root, env, record } = desktop(t);
  const proc = spawn(cli, ['dev', root, '--windows=2'], { env: { ...env, HOST_HOLD: '1' }, stdio: ['ignore', 'ignore', 'pipe'] });
  let errors = '';
  proc.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
  const exited = once(proc, 'close');
  t.after(() => proc.kill('SIGKILL'));
  const deadline = Date.now() + 8000;
  let lines = [];
  while (Date.now() < deadline && lines.length < 2) {
    await delay(25);
    if (existsSync(record)) lines = readFileSync(record, 'utf8').trim().split('\n');
  }
  assert.equal(lines.length, 2);
  const hosts = lines.map(line => JSON.parse(line));
  const start = performance.now();
  proc.kill('SIGTERM');
  assert.deepEqual(await exited, [1, null]);
  assert.match(errors, /Host terminated by SIGKILL/);
  assert.ok(performance.now() - start < 8000, 'termination exceeded the escalation deadline');
  for (const { pid, fb } of hosts) {
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    assert.equal(existsSync(dirname(fb.FB_BUNDLE_PATH)), false);
  }
});

test('link queues one URL through host stdin without exposing it', linuxOnly, t => {
  const { root, invoke } = desktop(t);
  const { root: project, app, entry } = JSON.parse(invoke(['doctor', root]).stdout);
  const target = (name = app, file = entry) => digest(JSON.stringify([project, name, file]));
  const url = 'sample://secret/path?token=private';
  for (const input of [undefined, url, `${url}\n`, Buffer.from(`${url}\n`)]) {
    const result = invoke(['link', project, '--url', input === undefined ? url : '-'], { input });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'URL queued');
    const [{ args, input: sent, fb, cwd, exposed }] = result.calls;
    assert.deepEqual([args, sent, fb, cwd], [['link'], url, { FB_LINK_TARGET: target() }, project]);
    assert.equal(exposed, false);
  }
  const leaky = invoke(['link', project, '--url', '-'], { input: url, env: { HOST_LEAK: '1' } });
  assert.deepEqual([leaky.status, leaky.stdout, leaky.stderr], [0, 'URL queued\n', '']);
  for (const [args, expected] of [[['--app', 'Other'], target('Other')], [['--entry', 'other'], target(app, 'other.js')]]) {
    const result = invoke(['link', project, '--url', '-', ...args], { input: url });
    assert.deepEqual([result.status, result.calls[0].fb], [0, { FB_LINK_TARGET: expected }]);
  }
  for (const extra of [{ HOST_EXIT: '1' }, { HOST_EXIT: '7' }, { HOST_SLEEP: '6000' }]) {
    const result = invoke(['link', project, '--url', url], { env: extra });
    assert.deepEqual([result.status, result.stderr.trim(), result.stdout, result.calls.map(call => call.args)], [1, 'unikit-desktop: URL not queued', '', [['link']]]);
    if (extra.HOST_SLEEP) assert.ok(result.elapsed >= 3900 && result.elapsed < 15000, `elapsed ${result.elapsed}`);
  }
  const longest = 'sample:' + 'x'.repeat(8185);
  for (const input of ['', '\n', 'sample://a\nsample://b\n', 'sample://a\r\n', 'sample://a\n\n', Buffer.concat([Buffer.from('sample://a'), Buffer.from([0xff])]),
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('sample://a')]), `${longest.slice(0, -1)}yy`, `${longest}\n\n`, `${longest}\nx`, 'a'.repeat(16384),
    'file:///etc/passwd', 'data:text/html,x', 'javascript:alert(1)', 'https://name:secret@sample.org', 'sample://bad%zz', 'sample://a b']) {
    const result = invoke(['link', project, '--url', '-'], { input });
    assert.deepEqual([result.status, result.stderr.trim(), result.calls], [1, 'unikit-desktop: Invalid URL', []]);
  }
  for (const input of [longest, `${longest}\n`]) assert.deepEqual(invoke(['link', project, '--url', '-'], { input }).calls[0].input, longest);
  for (const bad of ['opaque', 'file:///home/private', 'data:text/html,private', 'JaVaScript:private', 'https://name:private@sample.org',
    'sample://hello\nprivate', 'demo://bad%zz', 'app:' + 'x'.repeat(8192), 'x'.repeat(64) + '://inbox']) {
    const result = invoke(['link', project, '--url', bad]);
    assert.deepEqual([result.status, result.stderr.trim(), result.calls], [1, 'unikit-desktop: Invalid URL', []]);
  }
});

test('--listen-urls and --url are accepted only where they apply', linuxOnly, t => {
  const { root, invoke } = desktop(t);
  for (const [args, pattern] of [
    [['doctor', root, '--listen-urls', 'app'], /dev\|run: --listen-urls/], [['build', root, '--listen-urls', 'app'], /dev\|run: --listen-urls/],
    [['link', root, '--listen-urls', 'app', '--url', 'sample://x'], /dev\|run: --listen-urls/],
    [['run', root, '--listen-urls', 'app', '--listen-urls', 'app'], /dev\|run: --listen-urls/],
    [['link', root, '--url', 'sample://x', '--url', 'sample://y'], /link: --url/],
    [['dev', root, '--url=sample://x', '--url=-'], /link: --url/],
    [['link', root, '--url', '--private'], /link: --url/],
    [['link', root], /link: --url/], [['link', root, '--aot', '--url', 'sample://x'], /dev: --aot/], [['link', root, 'extra', 'positional'], /<doctor\|build/],
  ]) {
    const result = invoke(args);
    assert.deepEqual([result.status, result.calls], [1, []]);
    assert.match(result.stderr, pattern);
  }
  for (const command of ['run', 'dev']) {
    for (const scheme of ['', 'app:', '1app', 'a'.repeat(64), 'file', 'FILE', 'Data', 'javascript', 'Blob']) {
      const result = invoke([command, root, '--listen-urls', scheme]);
      assert.deepEqual([result.status, result.stderr.trim(), result.calls], [1, 'unikit-desktop: Invalid link scheme', []]);
    }
  }
});

test('notification permission applies only to the opted-in app process', linuxOnly, t => {
  const { root, invoke } = desktop(t);
  const flag = '--allow-notifications';
  for (const args of [['build'], ['doctor'], ['link', '--url', 'app://test'], ['dev', flag], ['run', flag]]) {
    const result = invoke([...args, root, flag]);
    assert.deepEqual([result.status, result.calls], [1, []]);
    assert.match(result.stderr, /dev\|run: --allow-notifications/);
  }
  for (const app of ['x'.repeat(129), '한'.repeat(43), 'x\ny']) {
    const result = invoke(['dev', flag, '--app', app, root]);
    assert.deepEqual([result.status, result.stderr.trim(), result.calls], [1, 'unikit-desktop: Invalid notification app name', []]);
  }
  const { cache } = JSON.parse(invoke(['doctor', root]).stdout);
  for (const [args, permission] of [
    [['dev', '--aot', flag], [undefined, '1']], [['run'], [undefined]], [['run', flag], ['1']],
    [['dev', flag, '--listen-urls', 'sample'], ['1']], [['dev'], [undefined]], [['build'], [undefined]],
  ]) {
    const result = invoke([...args, root]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.calls.map(({ fb }) => fb.FB_ALLOW_NOTIFICATIONS), permission);
    const dir = JSON.parse(readFileSync(join(cache, 'latest.json'), 'utf8'));
    assert.doesNotMatch(readFileSync(join(dir, 'manifest.json'), 'utf8'), /notification/i);
  }
});

test('only opted-in app executions receive the link target and scheme', linuxOnly, t => {
  const { root, invoke } = desktop(t);
  const identity = JSON.parse(invoke(['doctor', root]).stdout);
  assert.deepEqual(Object.keys(identity).sort(), ['app', 'cache', 'data', 'entry', 'host', 'platform', 'root', 'versions', 'viewport']);
  const { root: project, app, entry, cache } = identity;
  const target = () => digest(JSON.stringify([project, app, entry]));
  const built = invoke(['build', project]);
  assert.equal(built.status, 0, built.stderr);
  assert.deepEqual(built.calls.map(({ args, fb }) => [args[0], fb]), [['compile', {}]]);
  const manifest = readFileSync(join(JSON.parse(readFileSync(join(cache, 'latest.json'), 'utf8')), 'manifest.json'), 'utf8');
  assert.deepEqual(Object.keys(JSON.parse(manifest)).sort(), ['aot', 'app', 'assets', 'entry', 'hostHash', 'versions']);
  for (const [args, expected] of [
    [['run'], [undefined, undefined, undefined]], [['run', '--listen-urls', 'MyApp'], [target(), 'myapp', undefined]],
    [['run', '--listen-urls', 'app', '--url', 'sample://open'], [target(), 'app', 'sample://open']],
    [['dev'], [undefined, undefined, undefined]], [['dev', '--listen-urls', 'app', '--url', 'sample://open'], [target(), 'app', 'sample://open']],
  ]) {
    const result = invoke([args[0], project, ...args.slice(1)]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.calls.map(delivered), [expected]);
  }
  const aot = invoke(['dev', project, '--aot', '--listen-urls', 'app']);
  assert.equal(aot.status, 0, aot.stderr);
  assert.deepEqual(aot.calls.map(({ args, fb }) => [args[0] === 'compile' ? 'compile' : 'run', delivered({ fb })]),
    [['compile', [undefined, undefined, undefined]], ['run', [target(), 'app', undefined]]]);
});

test('watchBundle rebundles debounced source and asset changes atomically, ignores dependency trees and reports bundle errors', { skip: process.platform === 'win32' }, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'unikit-watch-')));
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'unikit-watch-out-')));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }); });
  const write = (path, content) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); };
  const touch = path => write(path, readFileSync(path, 'utf8') + '\n');
  for (const path of ['index.js', 'src/app.tsx', 'assets/logo.png', 'node_modules/dep/index.js', '.git/config', 'README.md']) write(join(root, path), '');
  write(join(dir, 'app.bundle.js'), 'v0');
  mkdirSync(join(dir, 'assets'));
  write(join(dir, 'assets/stale.png'), 'v0');
  let builds = 0, failing = false;
  const rebundle = async staging => {
    const version = 'v' + ++builds;
    if (failing) throw new Error('bundle exploded');
    write(join(staging, 'app.bundle.js'), version);
    write(join(staging, 'assets/logo.png'), version);
  };
  const lines = [];
  const watcher = watchBundle({ root }, dir, rebundle, line => lines.push(line));
  t.after(() => watcher.close());
  const bundle = join(dir, 'app.bundle.js');
  const current = () => readFileSync(bundle, 'utf8');
  const until = async (predicate, label) => {
    const deadline = Date.now() + 8000;
    while (!predicate() && Date.now() < deadline) await delay(20);
    assert.ok(predicate(), label);
  };
  const ino = statSync(bundle).ino;
  touch(join(root, 'src/app.tsx'));
  await until(() => current() === 'v1', 'source change never rebundled');
  assert.notEqual(statSync(bundle).ino, ino, 'bundle was not replaced atomically');
  assert.equal(readFileSync(join(dir, 'assets/logo.png'), 'utf8'), 'v1', 'rebundled assets were not swapped in');
  assert.ok(!existsSync(join(dir, 'assets/stale.png')), 'stale assets were not pruned');
  assert.match(lines.at(-1), /^UniKit: reloaded app\.bundle\.js in \d+\.\ds$/);
  assert.deepEqual(readdirSync(dir).filter(name => name.startsWith('.reload-')), [], 'staging directory left behind');
  for (const path of ['index.js', 'src/app.tsx', 'assets/logo.png']) touch(join(root, path));
  await delay(700);
  assert.equal(builds, 2, 'rapid changes were not debounced into one rebuild');
  assert.equal(current(), 'v2');
  for (const path of ['node_modules/dep/index.js', '.git/config', 'README.md']) touch(join(root, path));
  await delay(700);
  assert.equal(builds, 2, 'ignored paths triggered a rebuild');
  failing = true;
  touch(join(root, 'src/app.tsx'));
  await until(() => lines.length >= 3, 'bundle error was never reported');
  assert.equal(lines.at(-1), 'UniKit: reload failed: bundle exploded');
  assert.equal(current(), 'v2', 'a failed bundle replaced the running one');
  failing = false;
  touch(join(root, 'src/app.tsx'));
  await until(() => current() === 'v4', 'watcher stopped after a bundle error');
  watcher.close();
  touch(join(root, 'src/app.tsx'));
  await delay(700);
  assert.equal(builds, 4, 'closed watcher kept rebuilding');
});

test('watchBundle swaps assets before publishing the bundle, keeps the old bundle when publishing fails and recovers from a missing bundle directory', { skip: process.platform === 'win32' }, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'unikit-watch-')));
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'unikit-watch-out-')));
  t.after(() => { rmSync(root, {recursive: true, force: true}); rmSync(dir, {recursive: true, force: true}); });
  const write = (path, content) => { mkdirSync(dirname(path), {recursive: true}); writeFileSync(path, content); };
  const source = join(root, 'index.js');
  const bundle = join(dir, 'app.bundle.js');
  const logo = join(dir, 'assets/logo.png');
  const published = () => existsSync(bundle) && statSync(bundle).isFile() ? readFileSync(bundle, 'utf8') : null;
  const leftovers = () => readdirSync(dir).filter(name => name.startsWith('.reload-'));
  write(source, '');
  write(bundle, 'v0');
  let builds = 0;
  const rebundle = async staging => {
    const version = 'v' + ++builds;
    write(join(staging, 'app.bundle.js'), version);
    write(join(staging, 'assets/logo.png'), version);
  };
  const lines = [];
  const watcher = watchBundle({root}, dir, rebundle, line => lines.push(line));
  t.after(() => watcher.close());
  const until = async (predicate, label) => {
    const deadline = Date.now() + 8000;
    while (!predicate() && Date.now() < deadline) await delay(20);
    assert.ok(predicate(), label);
  };
  rmSync(bundle);
  mkdirSync(join(bundle, 'occupied'), {recursive: true});
  write(source, '// edited');
  await until(() => lines.length === 1, 'failed bundle publish was never reported');
  assert.match(lines[0], /^UniKit: reload failed: EISDIR/);
  assert.equal(readFileSync(logo, 'utf8'), 'v1', 'assets were not swapped before the bundle was published');
  assert.deepEqual(leftovers(), [], 'staging directory left behind');
  rmSync(bundle, {recursive: true});
  write(bundle, 'v0');
  write(source, '// edited again');
  await until(() => published() === 'v2', 'watcher stopped after a failed publish');
  assert.equal(readFileSync(logo, 'utf8'), 'v2');
  assert.match(lines.at(-1), /^UniKit: reloaded app\.bundle\.js in \d+\.\ds$/);
  rmSync(dir, {recursive: true, force: true});
  write(source, '// edited while the bundle directory is missing');
  await until(() => lines.length === 3, 'missing bundle directory was never reported');
  assert.match(lines.at(-1), /^UniKit: reload failed: ENOENT/);
  assert.equal(builds, 2, 'bundler ran without a staging directory');
  mkdirSync(dir);
  write(bundle, 'v0');
  write(source, '// edited after the bundle directory returned');
  await until(() => published() === 'v3', 'watcher stayed busy after a missing bundle directory');
  assert.equal(readFileSync(logo, 'utf8'), 'v3');
  assert.deepEqual(leftovers(), []);
});

test('unikit dev with Skia runs the host with live reload, rebundles into the running bundle directory and stops the watcher with the host', { skip: process.platform === 'win32' }, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'unikit-skia-dev-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, content) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); };
  const record = join(root, 'record');
  const entries = () => existsSync(record) ? readFileSync(record, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  write(join(root, 'package.json'), JSON.stringify({ name: 'skia-dev', main: 'index.js' }));
  write(join(root, 'index.js'), '');
  write(join(root, 'node_modules/metro/package.json'), '{"name":"metro"}');
  write(join(root, 'node_modules/metro/index.js'), `let version = 0;
exports.loadConfig = async ({ cwd }, defaults) => ({ ...defaults, projectRoot: cwd });
exports.runBuild = async (config, { out }) => {
  require('node:fs').appendFileSync(${JSON.stringify(record)}, JSON.stringify({ out }) + '\\n');
  require('node:fs').writeFileSync(out, 'v' + ++version);
  return { assets: [] };
};`);
  write(join(root, 'node_modules/@react-native/metro-config/package.json'), '{"name":"@react-native/metro-config"}');
  write(join(root, 'node_modules/@react-native/metro-config/index.js'), `exports.setFrameworkDefaults = () => {};
exports.getDefaultConfig = () => ({ watchFolders: [], resolver: {}, serializer: { getModulesRunBeforeMainModule: () => [], getRunModuleStatement: () => '' } });`);
  write(join(root, 'node_modules/react-native/package.json'), '{"name":"react-native"}');
  write(join(root, 'node_modules/react-native/setup-env.js'), '');
  const bin = join(root, 'bin');
  write(join(bin, 'unikit-skia'), `#!${process.execPath}
import { appendFileSync, readFileSync, statSync } from 'node:fs';
const log = entry => appendFileSync(${JSON.stringify(record)}, JSON.stringify(entry) + '\\n');
const bundle = process.argv[3] + '/app.bundle.js';
let ino = statSync(bundle).ino;
log({ host: true, reload: process.env.UNIKIT_DEV_RELOAD, bundle: readFileSync(bundle, 'utf8') });
setInterval(() => {
  const next = statSync(bundle);
  if (next.ino !== ino) { ino = next.ino; log({ bundle: readFileSync(bundle, 'utf8') }); }
}, 20);
process.on('SIGTERM', () => { log({ exit: true }); process.exit(0); });
`);
  chmodSync(join(bin, 'unikit-skia'), 0o755);
  const runner = join(root, 'runner.mjs');
  write(runner, `import { runRust } from ${JSON.stringify(pathToFileURL(fileURLToPath(new URL('../src/rust.mjs', import.meta.url))).href)};
await runRust(JSON.parse(process.argv[2]));
`);
  const proc = spawn(process.execPath, [runner, JSON.stringify({ root, app: 'Skia', entry: 'index.js', desktopFabric: true, engine: 'skia', pluginDir: bin, data: join(root, 'data') })], { stdio: ['ignore', 'ignore', 'pipe'] });
  t.after(() => proc.kill('SIGKILL'));
  let errors = '';
  proc.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
  const until = async (predicate, label) => {
    const deadline = Date.now() + 15000;
    while (!predicate() && Date.now() < deadline) {
      if (proc.exitCode !== null) throw new Error(`runner exited early (${proc.exitCode}): ${errors}`);
      await delay(20);
    }
    assert.ok(predicate(), label);
  };
  await until(() => entries().some(entry => entry.host), 'host never started');
  const host = entries().find(entry => entry.host);
  assert.equal(host.reload, '1', 'live reload was not enabled for the host');
  assert.equal(host.bundle, 'v1');
  write(join(root, 'index.js'), '// edited');
  await until(() => entries().some(entry => entry.bundle === 'v2'), 'source change never reached the running host');
  assert.match(errors, /UniKit: reloaded app\.bundle\.js in \d+\.\ds/);
  const outs = entries().filter(entry => entry.out).map(entry => entry.out);
  assert.match(outs[0], /unikit-rust-[^/]+\/app\.bundle\.js$/);
  assert.match(outs[1], /unikit-rust-[^/]+\/\.reload-[^/]+\/app\.bundle\.js$/);
  write(join(root, 'node_modules/react-native/setup-env.js'), '// changed');
  await delay(700);
  assert.equal(entries().filter(entry => entry.out).length, 2, 'node_modules change triggered a rebuild');
  proc.kill('SIGTERM');
  const [code, signal] = await once(proc, 'close');
  assert.deepEqual([code, signal], [0, null], errors);
  assert.ok(entries().some(entry => entry.exit), 'SIGTERM was not forwarded to the host');
  assert.ok(!existsSync(dirname(outs[0])), 'bundle directory left behind');
});
