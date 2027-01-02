#!/usr/bin/env node
import { isUtf8 } from 'node:buffer';
import { readSync } from 'node:fs';
import { basename, isAbsolute, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { project, resolveHost } from '../src/project.mjs';
import { dev } from '../src/dev.mjs';
import { build, link, run } from '../src/runtime.mjs';
import { listenScheme } from '../src/linking.mjs';
import { packageApp, validPackageId } from '../src/package.mjs';
import { resolveRoute } from '../src/engine-defaults.mjs';
import { mergeViewportOptions, resolveViewport } from '../src/viewport.mjs';

const mac = process.platform === 'darwin';
const platform = mac ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform;
const name = basename(process.argv[1], '.mjs');
const legacy = mac ? 'patch, --target, --update-key, --update, --module, --aot' : 'link, --target, --url, --listen-urls, --allow-notifications, --windows, --inspect, --aot, UNIKIT_DESKTOP_HOST';
const usage = `${name} ${mac ? '<doctor|build|run|dev|package|patch>' : '<doctor|build|run|dev|link|package>'} [project] [--platform macos|linux|windows] [--engine skia|clay|rust|legacy] ` +
  (mac ? '[--entry FILE] [--app NAME] [build|run|package|patch: --output DIR] [patch: --version N --sign-key PRIVATE_PEM] [doctor|dev|build|package: --engine bun|jsc|hermes|hermes-rustra] [dev|build|package: --module PACKAGE] [build|package: --aot --id ID --update-key PUBLIC_PEM] [run: --update HTTPS_URL_OR_FILE]' : '[package: --id ID --output DIR [--target linux-x64|linux-arm64]] [--entry FILE] [--app NAME] [dev|run: --url URL] [dev|run: --listen-urls SCHEME] [dev|run: --allow-notifications] [dev|run: --windows 1..4] [link: --url URL|-] [dev: --aot | --inspect]');

const help = `${name} [project]    Run a React Native app here or at ./path/to/app
${name} build        Build the app
${name} run          Open the last build
${name} package      ${mac ? 'Create a DMG (--engine legacy) or a Clay app folder' : 'Create an app folder with --id ID --output DIR'}
${name} installer    Create a Linux x64 installer from a package: DIR --output FILE.run
${name} doctor       Check the project and runtime (JSON)
${name} check        Diagnose RN compatibility, built-in plugins and run commands (--json)

Defaults: dev, current folder, current OS. Optional defaults: unikit.json or package.json#unikit.
Overrides: --platform macos|linux|windows, --entry FILE, --app NAME
Viewport: --viewport phone|phone-se|phone-max|tablet|desktop|WxH, --fixed|--resizable, --profile desktop|ios|ios-phone|ios-pad, --safe-area none|iphone|T,R,B,L
Skia: default on Linux x64 in the source checkout
Clay: default in the source checkout on macOS arm64/x64 and Windows x64; --engine clay selects it on Linux x64
Linux x64 Skia and Clay: RN Fabric on Hermes with Rustra.
--rustra-plugin PACKAGE[,PACKAGE...] enables trusted installed plugins on Linux x64 Skia and Clay (repeatable).
--standalone selects the comparison Clay host on Linux x64.
First dev/build/package prepares missing hosts and Clay SDKs automatically. doctor is read-only.
Rust: --engine rust; default for Windows arm64
Legacy: --engine legacy keeps the previous engine: Hermes/Rustra on macOS, the C++ host on Linux, Rust on Windows. The npm package, Linux ARM64 and these flags stay legacy: ${legacy}
Rust package: --id ID --output DIR|APP.app
Use ${name} dev --help for all options.`;

function checkedURL(raw, initial = false) {
  const url = Buffer.byteLength(raw) <= 8192 && URL.canParse(raw) ? new URL(raw) : null;
  if (!url || /[\s\p{Cc}\\]|%(?![\da-f]{2})/iu.test(raw) || url.username || url.password ||
      (!initial && url.protocol.length > 64) || ['file:', 'data:', 'javascript:', 'blob:'].includes(url.protocol)) {
    throw new Error(initial ? 'Invalid initial URL' : 'Invalid URL');
  }
  return raw;
}

function queuedURL(value) {
  if (value !== '-') return checkedURL(value);
  const buffer = Buffer.alloc(8194);
  let size = 0;
  while (size < buffer.length) {
    const bytesRead = readSync(0, buffer, size, buffer.length - size, null);
    if (!bytesRead) break;
    size += bytesRead;
  }
  const end = buffer[size - 1] === 0x0a ? size - 1 : size;
  if (size === buffer.length || !isUtf8(buffer.subarray(0, end))) throw new Error('Invalid URL');
  return checkedURL(buffer.toString('utf8', 0, end));
}

async function main() {
  if (process.argv[2] === 'installer') {
    const {buildInstaller} = await import('../src/linux-installer.mjs');
    return buildInstaller(process.argv.slice(3));
  }
  if (process.argv[2] === 'check') {
    const {runCheckCommand} = await import('../src/check.mjs');
    return runCheckCommand(process.argv.slice(3));
  }
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    standalone: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, aot: { type: 'boolean' }, entry: { type: 'string' }, app: { type: 'string' },
    platform: { type: 'string', multiple: true }, inspect: { type: 'boolean', multiple: true },
    engine: { type: 'string' }, module: { type: 'string', multiple: true },
    'rustra-plugin': { type: 'string', multiple: true },
    viewport: { type: 'string' }, fixed: { type: 'boolean' }, resizable: { type: 'boolean' },
    profile: { type: 'string' }, 'safe-area': { type: 'string' },
    'update-key': { type: 'string' }, update: { type: 'string' },
    'sign-key': { type: 'string' }, version: { type: 'string' },
    id: { type: 'string', multiple: true }, output: { type: 'string', multiple: true }, target: { type: 'string', multiple: true },
    url: { type: 'string', multiple: true }, 'listen-urls': { type: 'string', multiple: true },
    'allow-notifications': { type: 'boolean', multiple: true }, windows: { type: 'string', multiple: true },
  } });
  if (values.help) return console.log(positionals.length ? usage : help);
  if (!positionals.length && name === 'unikit-desktop') return console.log(usage);
  const path = positionals[0];
  if (positionals.length === 1 && (isAbsolute(path) || /^\.{1,2}(?:\/|$)/.test(path))) positionals.unshift('dev');
  const [command = 'dev', directory = '.'] = positionals;
  const patch = mac && command === 'patch';
  if ((!patch && !['doctor', 'dev', 'build', 'run', 'link', 'package'].includes(command)) || positionals.length > 2) throw new Error(usage);
  if (patch ? !values['sign-key'] || !/^[1-9]\d*$/.test(values.version) || !Number.isSafeInteger(Number(values.version))
            : values['sign-key'] !== undefined || values.version !== undefined) throw new Error(usage);
  if (values.platform && values.platform.length !== 1) throw new Error(usage);
  const requested = values.platform?.[0] ?? platform;
  const route = resolveRoute({ engine: values.engine, command, values, requested, host: platform });
  if (values['rustra-plugin'] && (requested !== 'linux' || process.arch !== 'x64' || !(route === 'skia' || route === 'clay' && !values.standalone))) throw new Error('--rustra-plugin requires Linux x64 Skia or Clay with Hermes');
  if (values.standalone && (route !== 'clay' || requested !== 'linux')) throw new Error('--standalone requires Linux Clay');
  if (route !== 'legacy') {
    values.engine = route;
    const {rustCommand} = await import('../src/rust-package.mjs');
    return rustCommand(command, directory, values, requested, platform);
  }
  if (values.engine === 'legacy') values.engine = undefined;
  if (!['macos', 'linux'].includes(requested)) throw new Error('Unsupported platform: choose macos or linux');
  if (requested !== platform) throw new Error(`--platform ${requested} requires a ${requested} host`);
  const packaging = command === 'package';
  if ((values.engine !== undefined && (!mac || !['bun', 'jsc', 'hermes', 'hermes-rustra'].includes(values.engine) || !['doctor', 'dev', 'build', 'package'].includes(command))) ||
      (values.module && (!mac || !['dev', 'build', 'package'].includes(command) || values.module.some(name => !name.trim()))) ||
      (values['update-key'] !== undefined && (!mac || !(packaging || command === 'build') || !values['update-key'])) ||
      (values.update !== undefined && (!mac || command !== 'run' || !values.update))) throw new Error(usage);
  if (mac) {
    if (command === 'link' || values.target ||
        (values.id && (values.id.length !== 1 || !(packaging || command === 'build'))) ||
        (values.output && (values.output.length !== 1 || !['build', 'run', 'package', 'patch'].includes(command)))) throw new Error(usage);
  } else if ((values.id?.length ?? 0) !== Number(packaging) || (values.output?.length ?? 0) !== Number(packaging)) throw new Error(usage);
  if ((values.id && !validPackageId(values.id[0])) || (values.output && !values.output[0].trim())) throw new Error(usage);
  if (values.target && (!packaging || values.target.length !== 1 || !['linux-x64', 'linux-arm64'].includes(values.target[0]))) {
    throw new Error(usage);
  }
  const arch = values.target?.[0].slice('linux-'.length) ?? process.arch;
  const output = values.output ? resolve(values.output[0]) : undefined;
  if (values.aot && !(mac ? packaging || command === 'build' : command === 'dev')) throw new Error(usage);
  const launch = command === 'dev' || command === 'run';
  const schemes = values['listen-urls'] ?? [];
  const urls = values.url ?? [];
  const notices = values['allow-notifications'] ?? [];
  if (schemes.length > (launch ? 1 : 0) || notices.length > (launch ? 1 : 0) || urls.length > 1) throw new Error(usage);
  if (values.windows && (!launch || values.windows.length !== 1 || !/^[1-4]$/.test(values.windows[0]))) throw new Error(usage);
  const windows = Number(values.windows?.[0] ?? 1);
  if (values.inspect && (command !== 'dev' || values.aot || values.inspect.length !== 1 || windows !== 1)) {
    throw new Error(usage);
  }
  if (windows > 1 && (schemes.length || urls.length || notices.length)) {
    throw new Error('URLs and notification permission require a single window');
  }
  if (command === 'link') {
    if (!urls.length) throw new Error(usage);
    const url = queuedURL(urls[0]);
    return link(project(directory, values), resolveHost(), url);
  }
  if (!launch && urls.length) throw new Error(usage);
  const scheme = schemes.length ? listenScheme(schemes[0]) : undefined;
  const initialURL = urls.length ? checkedURL(urls[0], true) : undefined;
  const p = project(directory, values);
  p.viewport = resolveViewport(mergeViewportOptions(p.projectConfig?.values, values));
  if (mac) {
    if (values.inspect || values.windows || scheme || initialURL || notices.length) {
      throw new Error(usage);
    }
    const { macos, macHost, macEngine, buildMacApp, runMacApp, patchMacApp } = await import('../src/macos.mjs');
    const { nativePackages } = await import('../src/native-packages.mjs');
    const engine = values.engine ?? (values.aot || values.module ? 'bun' : macEngine);
    p.nativePackages = nativePackages(p.root, 'macos', engine);
    if (command === 'doctor') {
      const { discoverSwiftModules } = await import('../src/swift-modules.mjs');
      const swiftModules = discoverSwiftModules(p.root, 'macos');
      return console.log(JSON.stringify({ ...p, ...(swiftModules.length && { swiftModules }), platform, engine, host: macHost(engine) }, null, 2));
    }
    const key = values['update-key'] && resolve(values['update-key']);
    const update = values.update && (/^\w+:/.test(values.update) ? values.update : resolve(values.update));
    const signingKey = patch && resolve(values['sign-key']);
    process.chdir(p.root);
    if (patch) return patchMacApp(p, output, Number(values.version), signingKey);
    if (command === 'dev') return macos(p, engine, values.module);
    if (command === 'run') return runMacApp(p, output, update);
    return buildMacApp(p, output, values.id?.[0], packaging, {engine, key, modules: values.module, aot: values.aot});
  }
  if (!mac && p.viewport) {
    throw new Error('--viewport/--fixed/--resizable/--profile/--safe-area are not supported with Linux --engine legacy');
  }
  p.initialURL = initialURL;
  if (notices.length) {
    if (Buffer.byteLength(p.app) > 128 || /\p{Cc}/u.test(p.app)) throw new Error('Invalid notification app name');
    p.notifications = true;
  }
  const host = resolveHost(process.env, arch);
  if (command === 'doctor') return console.log(JSON.stringify({ ...p, platform, host }, null, 2));
  p.windows = windows;
  process.chdir(p.root);
  if (packaging) return packageApp(p, host, values.id[0], output, arch);
  if (command === 'run') return run(p, host, undefined, scheme);
  if (command === 'dev' && !values.aot) return dev(p, host, scheme, !!values.inspect);
  const dir = await build(p, host);
  if (command === 'dev') return run(p, host, dir, scheme);
}
main().catch(error => {
  console.error(`${name}: ${error.code?.startsWith('ERR_PARSE_ARGS_') ? usage : error.message}`);
  process.exitCode = error.exitCode ?? 1;
});
