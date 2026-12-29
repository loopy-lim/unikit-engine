import {execFileSync} from 'node:child_process';
import {copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildMobile} from './mobile.mjs';
import {bundlePortableApp} from './portable-bundle.mjs';
import {digest, json, project} from './project.mjs';
import {validPackageId} from './package.mjs';
import {launchRust, runRust, rustHost} from './rust.mjs';

const mobile = target => target === 'ios' || target === 'android';
const suffix = target => target === 'ios' ? '.app' : target === 'android' ? '.apk' : '';
const mobileID = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+$/;
const exists = path => lstatSync(path, {throwIfNoEntry: false});
const win = process.platform === 'win32';

async function stageRuntime(dir, clay) {
  if (clay) {
    (await import('./clay-sdk.mjs')).stageClaySDK(dirname(rustHost('unikit-clay')), dir);
    for (const file of ['LYNX-LICENSE', 'LYNX-NOTICE', 'CLAY-LICENSE', 'CLAY-LICENSE.flutter']) {
      copyFileSync(new URL(`../runtime/rust/clay/${file}`, import.meta.url), join(dir, file));
    }
  }
  for (const name of [clay ? 'unikit-clay' : 'unikit-desktop', 'unikit-network']) {
    const source = rustHost(name);
    copyFileSync(source, join(dir, basename(source)));
  }
  const node = win ? 'node.exe' : 'node';
  const bin = dirname(process.execPath);
  const license = [join(bin, 'LICENSE'), join(bin, '../LICENSE'), join(bin, '../share/doc/node/LICENSE')].find(exists);
  const config = process.config.variables;
  const shared = Object.entries(config).some(([key, value]) => /^node_shared(?:_|$)/.test(key) && (value === true || value === 'true'));
  if (shared || config.icu_gyp_path?.includes('system-icu') || !license || !readFileSync(license, 'utf8').includes('Node.js')) {
    throw new Error('Packaging requires an official Node distribution with bundled libraries and LICENSE');
  }
  copyFileSync(license, join(dir, 'NODE-LICENSE'));
  copyFileSync(process.execPath, join(dir, node));
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'runtime/portable'), {recursive: true});
  const extra = clay ? ['clay-sdk.mjs', 'clay-tree.mjs'] : [];
  for (const file of [...extra, 'rust.mjs', 'rust-fabric.mjs', 'rust-storage.mjs', 'rust-network.mjs', 'rust-images.mjs', 'rust-performance.mjs', 'rust-clipboard.mjs', 'rust-start.mjs']) {
    copyFileSync(new URL(file, import.meta.url), join(dir, 'src', file));
  }
  copyFileSync(new URL('../runtime/portable/init.js', import.meta.url), join(dir, 'runtime/portable/init.js'));
  if (win) writeFileSync(join(dir, 'start.cmd'), '@echo off\r\n"%~dp0node.exe" "%~dp0src\\rust-start.mjs"\r\n');
  else writeFileSync(join(dir, 'start'), `#!/bin/sh
set -eu
CDPATH=
file=$0
case "$file" in /*) ;; *) file=$PWD/$file ;; esac
while [ -L "$file" ]; do
  target=$(readlink "$file")
  case "$target" in /*) file=$target ;; *) file=$(dirname "$file")/$target ;; esac
done
cd -P "$(dirname "$file")"
exec ./node ./src/rust-start.mjs
`, {mode: 0o755});
}

function device(target, file, id) {
  const exec = (cmd, ...args) => execFileSync(cmd, args, {stdio: 'inherit', timeout: 120000});
  if (target === 'ios') {
    const sim = process.env.SIMULATOR_UDID || 'booted';
    exec('xcrun', 'simctl', 'install', sim, file);
    exec('xcrun', 'simctl', 'launch', '--terminate-running-process', sim, id);
  } else {
    exec('adb', 'install', '-r', file);
    exec('adb', 'shell', 'am', 'start', '-W', '-S', '-n', `${id}/dev.unikit.host.UnikitActivity`);
  }
}

async function make(p, target, id, output, packaging) {
  if (exists(output)) throw new Error('Rust destination already exists');
  mkdirSync(dirname(output), {recursive: true});
  const staging = mkdtempSync(join(dirname(output), '.unikit-stage-'));
  const file = join(staging, `app${suffix(target)}`);
  try {
    if (mobile(target)) await buildMobile(p, target, file, id);
    else {
      mkdirSync(file);
      await bundlePortableApp(p, file);
      if (packaging) await stageRuntime(file, p.engine === 'clay');
      writeFileSync(join(file, 'runtime.json'), JSON.stringify({app: p.app, id, target, arch: process.arch, packaging, engine: p.engine}));
    }
    if (exists(output)) throw new Error('Rust destination already exists');
    renameSync(file, output);
  } finally {
    rmSync(staging, {recursive: true, force: true});
  }
}

export async function rustCommand(command, directory, values, target, host) {
  if (!mobile(target) && (!['macos', 'linux', 'windows'].includes(target) || target !== host)) {
    throw new Error(`--platform ${target} requires a matching desktop host`);
  }
  const clay = values.engine === 'clay';
  if (clay && target === 'ios') throw new Error('Clay 4.3.0 has no mobile embedder SDK. Use --engine rust for iOS.');
  if (clay && !mobile(target)) (await import('./clay-sdk.mjs')).clayHost();
  const engine = clay ? 'Clay' : 'Rust';
  if (target === 'ios' && host !== 'macos') throw new Error('iOS Simulator requires macOS');
  const packaging = command === 'package';
  const allowed = ['platform', 'engine', 'entry', 'app'];
  if (command !== 'doctor' && (mobile(target) || packaging)) allowed.push('id');
  if (['build', 'package', 'run'].includes(command)) allowed.push('output');
  if (!['doctor', 'dev', 'build', 'package', 'run'].includes(command) || Object.keys(values).some(key => !allowed.includes(key)) ||
      (values.id && (values.id.length !== 1 || !validPackageId(values.id[0]))) ||
      (values.output && (values.output.length !== 1 || !values.output[0].trim())) || (packaging && !(values.id && values.output))) {
    throw new Error(`${engine}: doctor|dev|build|run|package; package requires --id ID --output PATH`);
  }
  const p = project(directory, values);
  const androidSDK = clay && target === 'android' && command !== 'run' && (await import('./clay-android.mjs')).androidClaySDK();
  if (clay) p.engine = 'clay';
  const id = values.id?.[0] ?? `dev.unikit.app${digest(p.root + '\0' + p.app).slice(0, 16)}`;
  if (mobile(target) && (!mobileID.test(id) || id.length > 180)) throw new Error('Expected a mobile reverse-DNS ID');
  let output = values.output && resolve(values.output[0]);
  if (output && !output.endsWith(suffix(target))) throw new Error(`Expected ${suffix(target)} output`);
  if (command === 'doctor') {
    const runtime = mobile(target) ? {script: fileURLToPath(new URL(`../runtime/rust/${target}/build.sh`, import.meta.url))}
      : {host: rustHost(clay ? 'unikit-clay' : 'unikit-desktop'), network: rustHost('unikit-network')};
    if (clay) runtime.sdk = androidSDK || (await import('./clay-sdk.mjs')).claySDK(dirname(runtime.host));
    if (runtime.script && !exists(runtime.script)) throw new Error('Missing mobile build tools');
    return console.log(JSON.stringify({...p, platform: target, engine: p.engine ?? 'rust', ...runtime}, null, 2));
  }
  process.chdir(p.root);
  if (command === 'dev') {
    if (!mobile(target)) return runRust(p);
    const tmp = mkdtempSync(join(tmpdir(), 'unikit-run-'));
    try {
      const file = join(tmp, `app${suffix(target)}`);
      await make(p, target, id, file, false);
      device(target, file, id);
    } finally { rmSync(tmp, {recursive: true, force: true}); }
    return;
  }
  const cache = join(p.cache, `${p.engine ?? 'rust'}-${target}-${process.arch}`, id);
  const current = join(cache, 'current');
  if (command === 'run') {
    if (!output) {
      if (!exists(current)) throw new Error(`No ${engine} build: run build first or pass --output`);
      const version = readFileSync(current, 'utf8');
      if (!/^build-[a-zA-Z0-9]{6}$/.test(version)) throw new Error('Invalid build reference');
      output = join(cache, version, `app${suffix(target)}`);
    }
    if (target === 'android') {
      const entries = execFileSync('unzip', ['-Z1', output], {encoding: 'utf8'}).split(/\r?\n/);
      if (entries.includes('lib/arm64-v8a/liblynx_clay_windowless.so') !== clay) throw new Error('Incompatible rendering engine');
    }
    if (mobile(target)) return device(target, output, id);
    const info = json(join(output, 'runtime.json'));
    if ((info.engine ?? 'rust') !== (p.engine ?? 'rust')) throw new Error('Incompatible rendering engine');
    if (info.app !== p.app || info.arch !== process.arch || info.target !== target || !validPackageId(info.id)) throw new Error(`Incompatible ${engine} build`);
    if (!info.packaging) return launchRust(p, output);
    const base = isAbsolute(process.env.XDG_DATA_HOME || '') ? process.env.XDG_DATA_HOME : join(homedir(), '.local/share');
    return launchRust({...p, data: join(base, 'unikit-desktop', info.id)}, output, output);
  }
  if (output) await make(p, target, id, output, packaging);
  else {
    mkdirSync(cache, {recursive: true});
    const version = mkdtempSync(join(cache, 'build-'));
    output = join(version, `app${suffix(target)}`);
    try {
      await make(p, target, id, output, false);
      writeFileSync(join(version, 'current'), basename(version));
      renameSync(join(version, 'current'), current);
    } catch (error) {
      rmSync(version, {recursive: true, force: true});
      throw error;
    }
  }
  console.log(output);
}
