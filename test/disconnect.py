import ctypes as c
import os
from pathlib import Path
import re
import signal
import subprocess as sp
import sys
import tempfile
import time
from smoke import ROOT, virtual_display


def disconnect(project, *, windows=1):
    out = Path(tempfile.mkdtemp(prefix='unikit-disconnect-'))
    print(out, flush=True)
    if c.CDLL(None).prctl(36, 1, 0, 0, 0):
        raise RuntimeError('Linux child subreaper required')
    with virtual_display(out) as display:
        env = dict(os.environ, DISPLAY=display, XDG_DATA_HOME=str(out/'data'), XDG_CACHE_HOME=str(out/'cache'))
        env.pop('WAYLAND_DISPLAY', None)
        log = out/'host.log'
        with log.open('w') as output:
            args = ['node', ROOT/'bin/unikit-desktop.mjs', 'dev', project]
            if windows > 1:
                args.extend(['--windows', str(windows)])
            cli = sp.Popen(args, env=env, stdout=output, stderr=output, start_new_session=True)
            try:
                deadline = time.monotonic() + 45
                while cli.poll() is None and time.monotonic() < deadline:
                    text = log.read_text(errors='replace')
                    pids = set(map(int, re.findall(r'Metro HMR ready pid=(\d+)', text)))
                    if (len(pids) == windows and text.count('Fabric epoch=1 tx=1 ') == windows
                            and text.count('presented 800x600') >= windows):
                        break
                    time.sleep(.1)
                else:
                    raise RuntimeError(f'Development surface not ready: {log}')
                if any(os.getpgid(pid) != cli.pid for pid in pids):
                    raise RuntimeError('Unexpected host process group')
                cli.kill()
                cli.wait(timeout=5)
                for pid in pids:
                    deadline = time.monotonic() + 8
                    while time.monotonic() < deadline:
                        child, status = os.waitpid(pid, os.WNOHANG)
                        if child:
                            if os.waitstatus_to_exitcode(status) != 71:
                                raise RuntimeError(f'Unexpected disconnected host status: {log}')
                            break
                        time.sleep(.1)
                    else:
                        raise RuntimeError(f'Disconnected host did not exit: {log}')
                text = log.read_text(errors='replace')
                if not all(text.count(s) == windows for s in (
                        'Metro session failed:', 'pending=0 retainedEmitters=0', 'RN host status=71')):
                    raise RuntimeError(f'Disconnected host did not fail cleanly: {log}')
                print('Metro disconnect: host exited 71' if windows == 1 else f'Metro disconnect: {windows} independent hosts exited 71')
            finally:
                try:
                    os.killpg(cli.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                cli.wait()


if __name__ == '__main__':
    disconnect(str(Path(sys.argv[1]).resolve()))
