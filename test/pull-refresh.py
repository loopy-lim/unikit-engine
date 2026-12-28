import ctypes as c
from pathlib import Path
import re
import shutil
import subprocess as sp
import tempfile
import time
from smoke import ROOT, smoke


def exercise(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')
    log = out/'host.log'

    def frame(want, pattern=False):
        end = time.monotonic() + 4
        while time.monotonic() < end and app.poll() is None:
            frames = re.findall(r'^presented 800x600 A (.*)$', log.read_text(errors='replace'), re.M)
            if frames and (re.fullmatch(want, frames[-1]) if pattern else frames[-1] == want):
                return frames[-1]
            time.sleep(.04)
        raise RuntimeError(f'Missing scroll state {want}: {log}')

    def wait(n, busy=0, enabled=1, y=0, short=0):
        frame(f'Pull Refresh {n} busy={busy} enabled={enabled} y={y} short={short}')

    def move(x, y):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        lib.XSync(conn, 0)
        time.sleep(.1)

    def button(down, key=2):
        xt.XTestFakeButtonEvent(conn, key, down, 0)
        lib.XSync(conn, 0)
        time.sleep(.15)

    def pull(distance, cancel=False):
        move(120, 210)
        button(1)
        move(120, 210 + distance)
        if cancel:
            code = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(b'Escape'))
            for down in (1, 0):
                xt.XTestFakeKeyEvent(conn, code, down, 0)
            lib.XSync(conn, 0)
        button(0)

    def change(y):
        move(510, y)
        button(1, 1)
        button(0, 1)

    def crop(name, w, h, x, y):
        image = out/f'{name}.png'
        sp.run(['import','-window','root',image], env=env,check=True,timeout=5)
        return sp.check_output(['magick',image,'-crop',f'{w}x{h}+{x}+{y}','-depth','8','rgb:-'])

    def icon(name, visible, top=102):
        data = crop(name, 36, 36, 182, top)
        if visible:
            if data.count(bytes.fromhex('9900ff')) < 60:
                raise RuntimeError(f'Missing refresh indicator: {out/name}.png')
        elif data != bytes.fromhex('112233') * (36*36):
            raise RuntimeError(f'Refresh residue: {out/name}.png')
        return data

    def pulled(name, top):
        data = crop(name, 36, 36, 182, top)
        if data.count(bytes.fromhex('ffffff')) < 300 or data.count(bytes.fromhex('9900ff')) < 20:
            raise RuntimeError(f'Missing partial refresh indicator: {out/name}.png')

    def row_of(x, color):
        data = crop('column', 1, 400, x, 80)
        return next((80 + i for i in range(400) if data[3*i:3*i+3] == bytes.fromhex(color)), None)

    wait(0)
    move(120, 210)
    lib.XDefaultRootWindow.restype = c.c_ulong
    root, child = c.c_ulong(lib.XDefaultRootWindow(conn)), c.c_ulong()
    coords = [c.c_int() for _ in range(5)]
    if not lib.XQueryPointer(conn, root, c.byref(root), c.byref(child), *(c.byref(n) for n in coords)) or not child.value:
        raise RuntimeError('No app window')
    lib.XSetInputFocus(conn, child, 2, 0)
    lib.XSync(conn, 0)
    pull(52)
    move(120, 140)
    button(1)
    move(120, 360)
    move(120, 256)
    button(0)
    wait(0)
    icon('reversed', False)
    pull(104, cancel=True)
    wait(0)
    icon('cancelled', False)
    pull(-84)
    wait(0, y=84)
    pull(180)
    wait(0)
    move(120, 210)
    button(1)
    move(120, 310)
    wait(0)
    icon('armed', True)
    button(0)
    wait(1, 1)
    busy = icon('busy', True)
    time.sleep(.18)
    if busy == icon('animated', True):
        raise RuntimeError('Refresh indicator did not animate')
    pull(104)
    wait(1, 1)
    change(106)
    wait(1)
    icon('finished', False)
    change(186)
    wait(1, enabled=0)
    pull(100)
    wait(1, enabled=0)
    change(186)
    change(266)
    wait(1, short=1)
    pull(110)
    wait(2, 1, short=1)
    change(106)
    wait(2, short=1)
    pull(100)
    wait(3, short=1)
    icon('rejected', False)
    pull(100)
    wait(4, 1, short=1)
    icon('accepted', True)
    print('RefreshControl threshold, cancellation, top, controlled spinner, remount, rejection and short content OK', flush=True)
    change(426)
    frame('Nested 0 out=0 in=0')
    if row_of(60, 'ff8800') != 240:
        raise RuntimeError(f'Nested marker did not start at rest: {out}')
    move(120, 160)
    button(1)
    move(120, 210)
    pulled('nested-pull', 90)
    move(120, 130)
    frame('Nested 0 out=30 in=0')
    icon('nested-collapsed', False, 90)
    if row_of(60, 'ff8800') != 210:
        raise RuntimeError(f'Outer scroll consumed the collapsed pull twice: {out}')
    move(120, 100)
    frame('Nested 0 out=60 in=0')
    if row_of(60, 'ff8800') != 180:
        raise RuntimeError(f'Outer drag stopped after inner control removal: {out}')
    time.sleep(.15)
    button(0)
    time.sleep(.25)
    frame('Nested 0 out=60 in=0')
    change(106)
    wait(4, 1, short=1)
    change(506)
    frame('Live 0 enabled=1 y=0 -')
    move(120, 210)
    button(1)
    move(120, 260)
    pulled('live-pull', 90)
    move(120, 180)
    frame('Live 0 enabled=0 y=30 B')
    icon('live-removed', False, 90)
    if row_of(120, 'f0f2f8') != 150:
        raise RuntimeError(f'Live scroll is not 30 after the control was removed: {out}')
    move(120, 120)
    frame('Live 0 enabled=0 y=90 B')
    if row_of(120, 'f0f2f8') != 90:
        raise RuntimeError(f'Removed control interrupted a normal drag: {out}')
    time.sleep(.15)
    button(0)
    frame('Live 0 enabled=0 y=90 B/E90')
    change(106)
    wait(4, 1, short=1)
    print('RefreshControl nested remainder and live removal OK', flush=True)
    change(346)
    frame('Events 10000 - dom=0')
    for throttle, start, step in [(10000, 0, 24), (10000, 72, -24), (16, 0, 24)]:
        if throttle == 16:
            change(106)
            frame('Events 16 B/48/0/E0 dom=0')
        move(150, 260)
        button(1)
        seen = 'B'
        for i in (1, 2, 3):
            y = start + step*i
            move(150, 260 - step*i)
            if i == 1 or throttle == 16:
                seen += f'/{y}'
            frame(f'Events {throttle} {seen} dom={y}')
        time.sleep(.12)
        button(0)
        if throttle != 16:
            seen += f'/{y}'
        frame(f'Events {throttle} {seen}/E{y} dom={y}')
    change(186)
    frame('Events -1 B/24/48/72/E72 dom=72')
    move(150, 350)
    for down in (1, 0):
        xt.XTestFakeButtonEvent(conn, 5, down, 0)
    lib.XSync(conn, 0)
    wheel = frame(r'Events -1 B/[0-9.]+/168/E168 dom=168', pattern=True)
    if not 72 < float(wheel.split('/')[1]) < 168:
        raise RuntimeError(f'No intermediate wheel sample: {wheel}')
    xt.XTestFakeButtonEvent(conn, 2, 1, 0)
    lib.XSync(conn, 0)
    time.sleep(.04)
    xt.XTestFakeMotionEvent(conn, -1, 150, 170, 0)
    lib.XSync(conn, 0)
    time.sleep(.02)
    button(0)
    coast = frame(r'Events -1 B/348/E348/M/[0-9.]+/500/S500 dom=500', pattern=True)
    if not 348 < float(coast.split('/')[4]) < 500:
        raise RuntimeError(f'No intermediate coast sample: {coast}')
    print('Scroll throttle: first and final samples, consecutive drags, live DOM, 16ms opt-out, wheel and coast OK', flush=True)


with tempfile.TemporaryDirectory(prefix='unikit-pull-') as temp:
    project = Path(temp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(ROOT/'test/pull-refresh/index.js', project/'index.js')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"PullRefresh"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in ('dev', 'aot'):
        smoke(mode, str(project), 'Pull Refresh', exercise)
