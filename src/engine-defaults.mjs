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
  if (requested === 'android' || requested === 'ios') {
    throw new Error('UniKit Engine is desktop-only. Use React Native tooling for Android and iOS.');
  }
  if (engine === 'clay' || engine === 'rust' || engine === 'skia') return engine;
  if (engine === 'legacy') return requested === 'windows' ? 'rust' : 'legacy';
  if (engine !== undefined) return 'legacy';
  if (requested === 'windows' && host !== 'windows') return 'rust';
  if (requested === 'windows') return arch === 'x64' && checkout ? 'clay' : 'rust';
  if (requested !== host || !clayHosts.has(`${systems[host]}-${arch}`) || !checkout) return 'legacy';
  if (legacyCommands.has(command) || legacyFlags.some(flag => values[flag] !== undefined)) return 'legacy';
  if (requested === 'linux' && env.UNIKIT_DESKTOP_HOST) return 'legacy';
  if (requested === 'linux' && values.standalone) return 'clay';
  return requested === 'linux' ? 'skia' : 'clay';
}
