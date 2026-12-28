import ctypes as c
from contextlib import contextmanager
import os
from pathlib import Path
import shutil
import subprocess as sp
import sys
import tempfile
import time
from smoke import ROOT, smoke


def exercise(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')
    log = out/'host.log'
    xt.XTestFakeMotionEvent(conn, -1, 100, 125, 0)
    lib.XDefaultRootWindow.restype = c.c_ulong
    root, child = c.c_ulong(lib.XDefaultRootWindow(conn)), c.c_ulong()
    coords = [c.c_int() for _ in range(5)]
    if not lib.XQueryPointer(conn, root, c.byref(root), c.byref(child), *(c.byref(i) for i in coords)) or not child.value:
        raise RuntimeError('Missing app window')
    lib.XSetInputFocus(conn, child, 2, 0)
    lib.XSync(conn, 0)

    def wait(text):
        deadline = time.monotonic() + 5
        while app.poll() is None and time.monotonic() < deadline:
            frames = [line for line in log.read_text(errors='replace').splitlines() if line.startswith('presented ')]
            if frames and text in frames[-1]:
                print(frames[-1], flush=True)
                return
            time.sleep(.04)
        raise RuntimeError(f'Missing {text}: {log}')

    @contextmanager
    def unchanged(expected):
        start = log.stat().st_size
        yield
        time.sleep(.25)
        frames = log.read_bytes()[start:].decode(errors='replace').splitlines()
        for frame in frames:
            if frame.startswith('presented ') and expected not in frame:
                raise RuntimeError(f'Unexpected state: {frame}')
        if app.poll() is not None:
            raise RuntimeError('Host exited during input')

    def key(name='Tab', shift=False):
        names = ['Shift_L', name] if shift else [name]
        for down in (1, 0):
            for k in names if down else reversed(names):
                code = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(k.encode()))
                if not code:
                    raise RuntimeError(f'Unknown keysym: {k}')
                xt.XTestFakeKeyEvent(conn, code, down, 0)
            lib.XSync(conn, 0)
            time.sleep(.05)

    def move(x, y, pause=.05):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        lib.XSync(conn, 0)
        time.sleep(pause)

    def click(x, y, button=1):
        move(x, y)
        for down in (1, 0):
            xt.XTestFakeButtonEvent(conn, button, down, 0)
            lib.XSync(conn, 0)
            time.sleep(.04)

    def capture(name):
        image = out/f'{name}.png'
        sp.run(['import', '-window', str(child.value), image], env=env, check=True, timeout=5)
        return sp.check_output(['magick', image, '-depth', '8', 'rgb:-'])

    def pixel(rgb, x, y):
        pos = (y * 800 + x) * 3
        return rgb[pos:pos + 3].hex()

    wait('App Overlays focus=none bg=0 show=0 req=0 dim=0 m=0 act=- can=0')
    base = capture('base')
    if pixel(base, 420, 110) != '008855':
        raise RuntimeError(f'Unexpected base pixel: {pixel(base, 420, 110)}')

    key('Tab')
    wait('focus=trigger bg=0 show=0 req=0 dim=0 m=0 act=- can=0')
    key('Return')
    wait('focus=m1 bg=0 show=1 req=0 dim=0 m=0 act=- can=0')

    modal_rgb = capture('modal')
    if pixel(modal_rgb, 420, 110) == '008855':
        raise RuntimeError('Modal backdrop did not layer over base view')
    if pixel(modal_rgb, 300, 260) != 'fff7ed':
        raise RuntimeError(f'Modal dialog card missing: {pixel(modal_rgb, 300, 260)}')

    key('Return')
    wait('focus=m1 bg=0 show=1 req=0 dim=0 m=1 act=- can=0')
    key('Tab')
    wait('focus=m2 bg=0 show=1 req=0 dim=0 m=1 act=- can=0')
    key('Tab')
    wait('focus=m1 bg=0 show=1 req=0 dim=0 m=1 act=- can=0')
    key('Tab', shift=True)
    wait('focus=m2 bg=0 show=1 req=0 dim=0 m=1 act=- can=0')

    click(280, 304, button=3)
    time.sleep(.15)
    modal_menu_rgb = capture('modal-menu')
    if modal_menu_rgb == modal_rgb:
        raise RuntimeError('Context menu did not render over modal')
    key('Escape')
    wait('focus=m2 bg=0 show=1 req=0 dim=0 m=1 act=- can=1')

    key('Escape')
    wait('focus=trigger bg=0 show=1 req=1 dim=1 m=1 act=- can=1')
    after_esc = capture('after-esc')
    if pixel(after_esc, 420, 110) != '008855':
        raise RuntimeError('Base view did not reappear after modal dismiss')

    key('Return')
    wait('focus=m1 bg=0 show=2 req=1 dim=1 m=1 act=- can=1')
    click(350, 94, button=1)
    wait('focus=trigger bg=0 show=2 req=1 dim=2 m=1 act=- can=1')

    click(120, 200, button=3)
    time.sleep(.15)
    menu_rgb = capture('menu-open')
    if menu_rgb == after_esc:
        raise RuntimeError('Context menu popup did not render')
    with unchanged('focus=trigger bg=0 show=2 req=1 dim=2 m=1 act=- can=1'):
        click(160, 251, button=1)
    click(160, 281, button=1)
    wait('focus=trigger bg=0 show=2 req=1 dim=2 m=1 act=2:2:Delete can=1')

    click(120, 200, button=3)
    time.sleep(.15)
    click(350, 94, button=1)
    wait('focus=trigger bg=0 show=2 req=1 dim=2 m=1 act=2:2:Delete can=2')

    key('Tab')
    wait('focus=second ')
    key('Tab')
    wait('focus=menu ')
    key('F10', shift=True)
    time.sleep(.15)
    key('Down')
    key('Up')
    key('Return')
    wait('focus=menu bg=0 show=2 req=1 dim=2 m=1 act=0:0:Rename can=2')

    key('Menu')
    time.sleep(.15)
    key('Escape')
    wait('focus=menu bg=0 show=2 req=1 dim=2 m=1 act=0:0:Rename can=3')

    before_disabled = capture('before-disabled')
    with unchanged('act=0:0:Rename can=3'):
        click(400, 200, button=3)
    if capture('after-disabled-click') != before_disabled:
        raise RuntimeError('Disabled context menu opened on right-click')
    key('Tab')
    wait('focus=disabled ')
    before_disabled_key = capture('before-disabled-key')
    with unchanged('act=0:0:Rename can=3'):
        key('F10', shift=True)
        key('Menu')
    if capture('after-disabled-key') != before_disabled_key:
        raise RuntimeError('Disabled context menu opened on keyboard trigger')

    click(350, 94, button=1)
    wait('bg=1 show=2 req=1 dim=2 m=1 act=0:0:Rename can=3')
    click(700, 510, button=3)
    key('End')
    end = capture('menu-end')
    if pixel(end, 775, 566) != '2563eb':
        raise RuntimeError('Last menu action not visible at window edge')
    click(700, 570)
    wait('act=39:39:Choice 39 can=3')
    click(700, 510, button=3)
    click(700, 40)
    wait('act=0:0:Choice 0 can=3')
    click(700, 510, button=3)
    click(700, 510, button=5)
    click(700, 40)
    wait('act=2:2:Choice 2 can=3 app=active')
    click(120, 200, button=3)
    lib.XSetInputFocus(conn, root, 2, 0)
    lib.XSync(conn, 0)
    wait('can=4 app=inactive')
    lib.XSetInputFocus(conn, child, 2, 0)
    lib.XSync(conn, 0)
    wait('can=4 app=active')


with tempfile.TemporaryDirectory(prefix='unikit-overlays-') as temp:
    project = Path(temp)/'app'
    project.mkdir()
    os.environ['XDG_CACHE_HOME'] = str(Path(temp)/'cache')
    for name in ('package.json', 'bun.lock', 'index.js'):
        shutil.copyfile(ROOT/'test/overlays'/name, project/name)
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"Overlays"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in sys.argv[1:] or ('dev', 'aot'):
        smoke(mode, str(project), 'Overlays', exercise)
