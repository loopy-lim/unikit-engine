import ctypes as c
import os
from pathlib import Path
import subprocess as sp
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from smoke import close, virtual_display

package, tmp = map(Path, sys.argv[1:])
lib = c.CDLL('libX11.so.6')
lib.XOpenDisplay.restype = c.c_void_p
with virtual_display(tmp) as display:
    env = dict(os.environ, DISPLAY=display, HOME=str(tmp))
    conn = c.c_void_p(lib.XOpenDisplay(display.encode()))
    if not conn.value:
        raise RuntimeError('Cannot open test display')
    try:
        with sp.Popen([package/'start'], cwd=tmp, env=env) as app:
            try:
                deadline = time.monotonic() + 20
                while time.monotonic() < deadline and app.poll() is None:
                    frame = sp.check_output(['import', '-window', 'root', '-crop', '160x100+0+0',
                                             '-depth', '8', 'rgb:-'], env=env, timeout=4)
                    if frame.count(bytes.fromhex('12ab34')) > 12000 and bytes.fromhex('ffffff') in frame:
                        break
                    time.sleep(.15)
                else:
                    raise RuntimeError('WebKit pixels missing from Clay window')
                close(lib, conn)
                if app.wait(timeout=10):
                    raise RuntimeError('WebView host shutdown failed')
                print('WebKitGTK → Fabric → Clay window pixels and shutdown OK')
            finally:
                if app.poll() is None:
                    app.kill()
    finally:
        lib.XCloseDisplay(conn)
