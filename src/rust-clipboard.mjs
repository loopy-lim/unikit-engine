import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';

export function clipboard(system = process.platform, run = execFileSync) {
  function transfer(input) {
    const write = input !== undefined;
    const options = {encoding: 'utf8', timeout: 2500, maxBuffer: 4 * 1024 * 1024, input,
      env: {...process.env, LC_ALL: 'en_US.UTF-8'}, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']};
    if (system === 'darwin') return run(write ? '/usr/bin/pbcopy' : '/usr/bin/pbpaste', [], options);
    if (system === 'win32') {
      const shell = join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
      const code = write ? '[Console]::InputEncoding=[Text.Encoding]::UTF8;Set-Clipboard -Value ([Console]::In.ReadToEnd())'
        : '[Console]::OutputEncoding=[Text.Encoding]::UTF8;[Console]::Write((Get-Clipboard -Raw))';
      return run(shell, ['-NoProfile', '-NonInteractive', '-STA', '-Command', code], options);
    }
    if (process.env.WAYLAND_DISPLAY && existsSync('/usr/bin/wl-copy') && existsSync('/usr/bin/wl-paste')) {
      return write ? run('/usr/bin/wl-copy', [], options) : run('/usr/bin/wl-paste', ['--no-newline'], options);
    }
    if (existsSync('/usr/bin/xclip')) return run('/usr/bin/xclip', ['-selection', 'clipboard', write ? '-in' : '-out'], options);
    if (existsSync('/usr/bin/xsel')) return run('/usr/bin/xsel', ['--clipboard', write ? '--input' : '--output'], options);
    throw new Error('No system clipboard available');
  }
  return {
    getConstants: () => ({}),
    async getString() { return transfer(); },
    setString(value) {
      if (typeof value !== 'string' || Buffer.byteLength(value) > 4 * 1024 * 1024) throw new Error('Invalid clipboard text');
      transfer(value);
    },
  };
}
