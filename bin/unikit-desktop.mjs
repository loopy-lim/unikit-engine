#!/usr/bin/env node
import { isUtf8 } from 'node:buffer';
import { readSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { project, resolveHost } from '../src/project.mjs';
import { dev } from '../src/dev.mjs';
import { build, link, run } from '../src/runtime.mjs';
import { listenScheme } from '../src/linking.mjs';
import { packageApp, validPackageId } from '../src/package.mjs';

const usage = 'unikit-desktop <doctor|build|run|dev|link|package> [project] [package: --id ID --output DIR [--target linux-x64|linux-arm64]] [--entry FILE] [--app NAME] [dev|run: --url URL] [dev|run: --listen-urls SCHEME] [dev|run: --allow-notifications] [dev|run: --windows 1..4] [link: --url URL|-] [dev: --aot | --inspect]';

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
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    help: { type: 'boolean', short: 'h' }, aot: { type: 'boolean' }, entry: { type: 'string' }, app: { type: 'string' },
    inspect: { type: 'boolean', multiple: true },
    id: { type: 'string', multiple: true }, output: { type: 'string', multiple: true }, target: { type: 'string', multiple: true },
    url: { type: 'string', multiple: true }, 'listen-urls': { type: 'string', multiple: true },
    'allow-notifications': { type: 'boolean', multiple: true }, windows: { type: 'string', multiple: true },
  } });
  const [command, directory = '.'] = positionals;
  if (values.help || !command) return console.log(usage);
  if (!['doctor', 'dev', 'build', 'run', 'link', 'package'].includes(command) || positionals.length > 2) throw new Error(usage);
  const packaging = command === 'package';
  if ((values.id?.length ?? 0) !== Number(packaging) || (values.output?.length ?? 0) !== Number(packaging)) throw new Error(usage);
  if (packaging && (!validPackageId(values.id[0]) || !values.output[0].trim())) throw new Error(usage);
  if (values.target && (!packaging || values.target.length !== 1 || !['linux-x64', 'linux-arm64'].includes(values.target[0]))) {
    throw new Error(usage);
  }
  const arch = values.target?.[0].slice('linux-'.length) ?? process.arch;
  const output = packaging ? resolve(values.output[0]) : undefined;
  if (values.aot && command !== 'dev') throw new Error(usage);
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
  p.initialURL = initialURL;
  if (notices.length) {
    if (Buffer.byteLength(p.app) > 128 || /\p{Cc}/u.test(p.app)) throw new Error('Invalid notification app name');
    p.notifications = true;
  }
  const host = resolveHost(process.env, arch);
  if (command === 'doctor') return console.log(JSON.stringify({ ...p, host }, null, 2));
  p.windows = windows;
  process.chdir(p.root);
  if (packaging) return packageApp(p, host, values.id[0], output, arch);
  if (command === 'run') return run(p, host, undefined, scheme);
  if (command === 'dev' && !values.aot) return dev(p, host, scheme, !!values.inspect);
  const dir = await build(p, host);
  if (command === 'dev') return run(p, host, dir, scheme);
}
main().catch(error => {
  console.error(`unikit-desktop: ${error.code?.startsWith('ERR_PARSE_ARGS_') ? usage : error.message}`);
  process.exitCode = error.exitCode ?? 1;
});
