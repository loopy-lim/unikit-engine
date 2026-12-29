import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';

function webURL(raw) {
  if (typeof raw !== 'string' || raw.length > 4096 || !/^https:\/\//i.test(raw) || /[\x00-\x20\x7f\\]|%0[ad]/i.test(raw)) return;
  try {
    const url = new URL(raw);
    if (url.hostname && !url.username && !url.password) return url.href;
  } catch { return; }
}

export function desktopLinking(system = process.platform, execute = promisify(execFile), exists = existsSync) {
  const shell = join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const command = (tool, args, env) => execute(tool, args, {timeout: 10000, windowsHide: true, maxBuffer: 65536, env});
  const powershell = (script, url) => command(shell, ['-NoProfile', '-NonInteractive', '-Command', script],
    url ? {...process.env, UNIKIT_LINK_TARGET: url} : undefined);
  async function available() {
    if (system === 'linux') {
      if (!exists('/usr/bin/xdg-open')) return false;
      const {stdout} = await command('/usr/bin/xdg-mime', ['query', 'default', 'x-scheme-handler/https']);
      return stdout.trim().endsWith('.desktop');
    }
    if (system === 'darwin') return exists('/usr/bin/open');
    if (system === 'win32') {
      const {stdout} = await powershell("Test-Path 'Registry::HKEY_CLASSES_ROOT\\https\\shell\\open\\command'");
      return stdout.trim() === 'True';
    }
    return false;
  }
  async function open(url) {
    if (system === 'win32') await powershell('Start-Process -FilePath $env:UNIKIT_LINK_TARGET -ErrorAction Stop', url);
    else if (system === 'darwin') await command('/usr/bin/open', [url]);
    else if (system === 'linux') await command('/usr/bin/xdg-open', [url]);
    else throw new Error('No system opener');
  }
  return {
    async canOpenURL(raw) {
      return !!webURL(raw) && await available().catch(() => false);
    },
    async openURL(raw) {
      const url = webURL(raw);
      if (!url) throw new Error('Only HTTPS links without credentials are supported');
      try { await open(url); } catch { throw new Error('Unable to open HTTPS link'); }
    },
    async openSettings() {
      if (system === 'darwin') return open('x-apple.systempreferences:');
      if (system === 'win32') return open('ms-settings:appsfeatures');
      const tool = ['/usr/bin/gnome-control-center', '/usr/bin/systemsettings'].find(exists);
      if (!tool) throw new Error('Desktop settings application unavailable');
      await command(tool, []);
    },
  };
}
