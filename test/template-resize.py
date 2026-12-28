import ctypes as c
import os
import tempfile
import subprocess as sp
import sys
import time
from pathlib import Path
from smoke import smoke


def resize(out, lib, conn, env, app):
    lib.XDefaultRootWindow.restype = c.c_ulong
    root = c.c_ulong(lib.XDefaultRootWindow(conn))
    parent, windows, count = c.c_ulong(), c.POINTER(c.c_ulong)(), c.c_uint()
    if not lib.XQueryTree(conn, root, c.byref(root), c.byref(parent), c.byref(windows), c.byref(count)) or not count.value:
        raise RuntimeError('No application window')
    window = c.c_ulong(windows[count.value-1])
    lib.XFree(windows)
    log = out/'host.log'

    def render(width, height, label):
        start = len(log.read_text(errors='replace'))
        lib.XResizeWindow(conn, window, width, height)
        lib.XSync(conn, 0)
        expected = f'{width}x{height}'
        image = out/f'{label}.png'
        deadline = time.monotonic()+10
        while app.poll() is None and time.monotonic() < deadline:
            trace = log.read_text(errors='replace')[start:]
            if f'SafeArea {expected}' in trace and f'presented {expected}' in trace:
                sp.run(['import', '-window', str(window.value), image], env=env, check=True, timeout=4)
                size = sp.check_output(['magick', 'identify', '-format', '%wx%h', image], text=True)
                text = sp.check_output(['tesseract', image, 'stdout', '--psm', '11'], text=True, stderr=sp.DEVNULL)
                if size == expected and 'Welcome to React Native' in ' '.join(text.split()):
                    return image
            time.sleep(.1)
        raise RuntimeError(f'Template did not reflow at {expected}: {log}')

    render(560, 540, 'small')
    restored = render(800, 600, 'restored')
    before = sp.check_output(['magick', out/'screen.png', '-depth', '8', 'rgb:-'])
    after = sp.check_output(['magick', restored, '-depth', '8', 'rgb:-'])
    if before != after or log.read_text().count('Running "HelloWorld"') != 1:
        raise RuntimeError('Template pixels or application instance changed after round trip')


    if env.get('GSETTINGS_BACKEND') != 'keyfile' or env.get('XDG_CONFIG_HOME') != config:
        raise RuntimeError('Refusing non-isolated appearance change')
    if before[:3] != bytes.fromhex('f3f3f3'):
        raise RuntimeError('Unexpected initial template theme')
    for scheme in ('prefer-dark', 'default'):
        sp.run(['gsettings', 'set', 'org.gnome.desktop.interface', 'color-scheme', scheme],
               check=True, env=env, timeout=4)
        deadline = time.monotonic()+6
        image = out/f'{scheme}.png'
        while time.monotonic() < deadline and app.poll() is None:
            sp.run(['import', '-window', str(window.value), image], env=env, check=True, timeout=4)
            pixels = sp.check_output(['magick', image, '-depth', '8', 'rgb:-'])
            if scheme == 'default' and pixels == before:
                break
            if scheme == 'prefer-dark' and pixels[:3] == b'\x00\x00\x00' and bytes.fromhex('193c47') in pixels:
                break
            time.sleep(.05)
        else:
            raise RuntimeError(f'Template theme failed: {image}')
    if log.read_text().count('Running "HelloWorld"') != 1:
        raise RuntimeError('Theme change restarted the app')
    print('Template light → dark → original RGB, same app', flush=True)


with tempfile.TemporaryDirectory(prefix='unikit-template-') as config:
    os.environ.update(GSETTINGS_BACKEND='keyfile', XDG_CONFIG_HOME=config)
    smoke('dev', str(Path(sys.argv[1]).resolve()), 'Welcome to React Native', resize)
