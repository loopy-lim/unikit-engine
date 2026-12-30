import ctypes as c
import os
from pathlib import Path
import shutil
import subprocess as sp
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from smoke import close, virtual_display

original, tmp, upgrade = map(Path, sys.argv[1:])
cli = Path(__file__).resolve().parents[2]/'bin/unikit-engine.mjs'
installers = {original: tmp/'Initial app.run', upgrade: tmp/'New app.run'}
for package, installer in installers.items():
    sp.run(['node', cli, 'installer', package, '--output', installer], check=True)
    package.rename(package.with_suffix('.moved'))
lib = c.CDLL('libX11.so.6')
lib.XOpenDisplay.restype = c.c_void_p
with virtual_display(tmp) as display:
    env = dict(DISPLAY=display, HOME=str(tmp), PATH='/usr/bin:/bin', LANG='en_US.UTF-8')
    conn = c.c_void_p(lib.XOpenDisplay(display.encode()))
    if not conn.value:
        raise RuntimeError('Cannot open isolated display')
    try:
        for package, data, expected in [(original, 'first', '1'), (original, 'second', '1'), (upgrade, 'first', '2')]:
            env['XDG_DATA_HOME'] = str(tmp/data)
            counter = tmp/data/'unikit-desktop/dev.unikit.random/Documents/launches'
            sp.run([installers[package]], check=True, env=env, cwd=tmp)
            installed = tmp/data/'unikit-apps/dev.unikit.random'
            desktop = tmp/data/'applications/unikit-dev.unikit.random.desktop'
            if shutil.which('desktop-file-validate'):
                sp.run(['desktop-file-validate', desktop], check=True)
            app = sp.Popen([installed/'start'], env=env, cwd=tmp)
            try:
                deadline = time.monotonic() + 15
                while not counter.exists() or counter.read_text() != expected:
                    if app.poll() is not None or time.monotonic() > deadline:
                        raise RuntimeError(f'Expected {expected} launches in {counter}')
                    time.sleep(.05)
                close(lib, conn)
                if app.wait(timeout=10):
                    raise RuntimeError('Plugin host shutdown failed')
            finally:
                if app.poll() is None:
                    app.kill()
                    app.wait()
        sp.run([installers[upgrade], '--uninstall'], check=True, env=env, cwd=tmp)
        if installed.is_symlink() or installed.exists() or desktop.exists() or counter.read_text() != '2':
            raise RuntimeError('Uninstall failed to preserve data or remove launchers')
    finally:
        lib.XCloseDisplay(conn)
print('RNFS, AsyncStorage and MMKV: isolated installation, upgrade without build cache and uninstall passed')
