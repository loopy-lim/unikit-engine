import { statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const clayHosts = new Set(['darwin-arm64', 'darwin-x64', 'linux-x64', 'win32-x64']);
const systems = { macos: 'darwin', linux: 'linux', windows: 'win32' };
const legacyCommands = new Set(['link', 'patch']);
const legacyFlags = ['target', 'url', 'listen-urls', 'allow-notifications', 'windows', 'inspect', 'aot', 'sign-key', 'version', 'update-key', 'update', 'module'];
const root = fileURLToPath(new URL('../', import.meta.url));
const isFile = path => statSync(path, { throwIfNoEntry: false })?.isFile() === true;

export function clayCheckout(dir = root) {
  return isFile(join(dir, 'src/clay-sdk.mjs')) && !isFile(join(dir, 'prebuilt/runtime.json'));
}

export function resolveRoute({ engine, command, values, requested, host, arch = process.arch, env = process.env, checkout = clayCheckout() }) {
  if (engine === 'clay' || engine === 'rust') return engine;
  if (engine === 'legacy') return ['windows', 'ios', 'android'].includes(requested) ? 'rust' : 'legacy';
  if (engine !== undefined) return 'legacy';
  if (requested === 'android') return checkout && host !== 'windows' && clayHosts.has(`${systems[host]}-${arch}`) ? 'clay' : 'rust';
  if (requested === 'ios') return checkout && host === 'macos' && clayHosts.has(`darwin-${arch}`) ? 'clay' : 'rust';
  if (requested === 'windows' && host !== 'windows') return 'rust';
  if (requested === 'windows') return arch === 'x64' && checkout ? 'clay' : 'rust';
  if (requested !== host || !clayHosts.has(`${systems[host]}-${arch}`) || !checkout) return 'legacy';
  if (legacyCommands.has(command) || legacyFlags.some(flag => values[flag] !== undefined)) return 'legacy';
  if (requested === 'linux' && env.UNIKIT_DESKTOP_HOST) return 'legacy';
  return 'clay';
}
