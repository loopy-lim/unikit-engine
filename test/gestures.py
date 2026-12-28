import ctypes as c
import os
import re
import shutil
import subprocess as sp
import sys
import tempfile
import time
from pathlib import Path
from smoke import ROOT, smoke


def exercise(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')
    log = out / 'host.log'

    def move(x, y, pause=0.06):
        xt.XTestFakeMotionEvent(conn, -1, x + 16, y, 0)
        lib.XSync(conn, 0)
        time.sleep(pause)

    def button(number, down, pause=0.04):
        xt.XTestFakeButtonEvent(conn, number, down, 0)
        lib.XSync(conn, 0)
        time.sleep(pause)

    def click(x, y):
        move(x, y)
        button(1, 1)
        button(1, 0)

    def last_frame():
        frames = [
            line
            for line in log.read_text(errors='replace').splitlines()
            if line.startswith('presented ')
        ]
        return frames[-1] if frames else ''

    def wait(*labels, pred=None):
        deadline = time.monotonic() + 5
        while app.poll() is None and time.monotonic() < deadline:
            frame = last_frame()
            if frame and all(label in frame for label in labels) and (pred is None or pred(frame)):
                print(frame, flush=True)
                return frame
            time.sleep(0.04)
        raise RuntimeError(f'Missing {labels}: {log}')

    def pan_updates(frame):
        m = re.search(r'pan=b\d+/s\d+/u(\d+)/c(\d+)/', frame)
        return (int(m.group(1)), int(m.group(2))) if m else (0, 0)

    def lp_durations(frame):
        m = re.search(r'lp=b\d+/s\d+/m\d+/e\d+/ok\d+/can\d+/f\d+/fail\d+ dur=(\d+)/(\d+)', frame)
        return (int(m.group(1)), int(m.group(2))) if m else (0, 0)

    def v3lp_duration(frame):
        m = re.search(r'v3lp=b\d+/a\d+/d\d+/ok\d+/f\d+ dur=(\d+)', frame)
        return int(m.group(1)) if m else 0

    def hold(x, y, seconds=0.45):
        move(x, y)
        button(1, 1)
        time.sleep(seconds)

    move(700, 450)
    lib.XDefaultRootWindow.restype = c.c_ulong
    root, child = c.c_ulong(lib.XDefaultRootWindow(conn)), c.c_ulong()
    coords = [c.c_int() for _ in range(5)]
    if (
        not lib.XQueryPointer(conn, root, c.byref(root), c.byref(child), *(c.byref(i) for i in coords))
        or not child.value
    ):
        raise RuntimeError('Missing app window')

    def focus(window):
        lib.XSetInputFocus(conn, window, 2, 0)
        lib.XSync(conn, 0)
        time.sleep(0.06)

    focus(child)
    click(140, 220)
    wait('tap=b0/s0/e0/ok0/f0/fail0', 'pan=b0/s0/u0/c0/e0/ok0/can0/f0', 'gen=1 m=1 rej=1')

    click(140, 220)
    wait('tap=b1/s1/e1/ok1/f1/fail0 xy=100,70')

    move(140, 220)
    button(1, 1)
    move(260, 220)
    button(1, 0)
    wait('tap=b2/s1/e1/ok1/f2/fail1')

    move(140, 220)
    button(1, 1)
    focus(root)
    wait('tap=b3/s1/e1/ok1/f3/fail2')
    focus(child)
    button(1, 0)

    click(340, 220)
    wait('pan=b1/s0/u0/c0/e0/ok0/can0/f1')

    move(340, 220)
    button(1, 1)
    move(360, 230)
    move(390, 245)
    move(420, 260)
    button(1, 0)
    frame = wait(
        'pan=b2/s1/',
        '/e1/ok1/can0/f2 tr=80,40', 'local=147,123',
        pred=lambda f: pan_updates(f)[0] >= 2 and pan_updates(f)[1] >= 2,
    )
    u1, c1 = pan_updates(frame)
    sp.run(['import', '-window', 'root', out/'gesture-pan.png'], env=env, check=True, timeout=5)

    move(340, 220)
    button(1, 1)
    move(385, 240)
    focus(root)
    wait(
        'pan=b3/s2/',
        '/e2/ok1/can1/f3',
        pred=lambda f: pan_updates(f)[0] > u1 and pan_updates(f)[1] > c1,
    )
    focus(child)
    button(1, 0)

    click(660, 220)
    wait('v3=b1/a1/d1/ok1/f1')

    click(120, 364)
    wait('gen=1 m=0 rej=1')

    click(140, 220)
    move(340, 220)
    button(1, 1)
    move(410, 250)
    button(1, 0)
    time.sleep(0.15)
    after_unmount = last_frame()
    if 'tap=b3/s1/e1/ok1/f3/fail2' not in after_unmount or 'pan=b3/s2/' not in after_unmount:
        raise RuntimeError(f'Unmounted gestures fired: {after_unmount}')

    click(300, 364)
    wait('gen=2 m=1 rej=1')

    click(140, 220)
    wait('tap=b4/s2/e2/ok2/f4/fail2 xy=100,70')

    u_before, c_before = pan_updates(last_frame())
    move(340, 220)
    button(1, 1)
    move(370, 235)
    move(410, 250)
    button(1, 0)
    wait(
        'pan=b4/s3/',
        '/e3/ok2/can1/f4 tr=70,30', 'local=133,110',
        pred=lambda f: pan_updates(f)[0] > u_before and pan_updates(f)[1] > c_before,
    )

    click(660, 220)
    wait('v3=b2/a2/d2/ok2/f2')
    click(510, 360)
    wait('single=1')
    move(70, 445)
    button(1, 1)
    move(95, 445)
    wait('detached=C')
    move(160, 445)
    button(1, 0)
    move(70, 445)
    button(1, 1)
    move(130, 445)
    button(1, 0)
    wait('detached=CE')

    hold(390, 460)
    wait(
        'lp=b1/s1/m0/e0/ok0/can0/f0/fail0',
        'xy=70,40',
        pred=lambda f: lp_durations(f)[1] >= 300,
    )
    sp.run(['import', '-window', 'root', out/'gesture-held.png'], env=env, check=True, timeout=5)
    move(396, 460)
    wait('lp=b1/s1/m1/e0/ok0/can0/f0/fail0')
    button(1, 0)
    wait(
        'lp=b1/s1/m1/e1/ok1/can0/f1/fail0',
        pred=lambda f: lp_durations(f)[0] >= lp_durations(f)[1] >= 300,
    )

    click(390, 460)
    wait('lp=b2/s1/m1/e1/ok1/can0/f2/fail1')

    move(390, 460)
    button(1, 1)
    move(436, 460)
    button(1, 0)
    wait('lp=b3/s1/m2/e1/ok1/can0/f3/fail2')

    hold(390, 460)
    wait('lp=b4/s2/m2/e1/ok1/can0/f3/fail2')
    move(436, 460)
    wait('lp=b4/s2/m3/e2/ok1/can1/f4/fail3')
    button(1, 0)

    hold(390, 460)
    wait('lp=b5/s3/m3/e2/ok1/can1/f4/fail3')
    focus(root)
    wait('lp=b5/s3/m3/e3/ok1/can2/f5/fail4')
    focus(child)
    button(1, 0)

    hold(546, 460)
    wait('ex=l1/1/0/0t1/0/0/1')
    button(1, 0)
    wait('ex=l1/1/1/0t1/0/0/1')
    click(546, 460)
    wait('ex=l2/1/1/1t2/1/1/1')

    hold(702, 460)
    wait('sib=l1/1/0/0t1/0/0/1')
    button(1, 0)
    wait('sib=l1/1/1/0t1/0/0/1')
    click(702, 460)
    wait('sib=l2/1/1/1t2/1/1/1')

    hold(700, 342)
    wait('v3lp=b1/a1/d0/ok0/f0', pred=lambda f: v3lp_duration(f) >= 300)
    button(1, 0)
    wait('v3lp=b1/a1/d1/ok1/f1', pred=lambda f: v3lp_duration(f) >= 300)
    click(700, 342)
    wait('v3lp=b2/a1/d1/ok1/f2')

    click(140, 545)
    wait('legacy=BFS')
    click(140, 545)
    click(140, 545)
    wait('legacy=BFSBD')
    click(140, 545)
    move(490, 545)
    button(1, 1)
    deadline = time.monotonic() + .55
    while time.monotonic() < deadline and not last_frame().endswith('legacy=BFSBDBFS'):
        time.sleep(.02)
    if not last_frame().endswith('legacy=BFSBDBFS'):
        raise RuntimeError(f'Legacy single tap blocked until unrelated release or timeout: {log}')
    button(1, 0)
    print('Legacy TapGestureHandler: timeout, double tap and unrelated down unblock OK', flush=True)
    move(390, 545)
    button(1, 1)
    move(546, 545, 0)
    button(1, 0)
    wait('detached=CEE')
    after_press = last_frame()
    for label in (
        'tap=b4/s2/e2/ok2/f4/fail2',
        'pan=b4/s3/',
        'v3=b2/a2/d2/ok2/f2',
        'gen=2 m=1 rej=1',
        'single=1 detached=CEE',
    ):
        if label not in after_press:
            raise RuntimeError(f'LongPress disturbed {label}: {after_press}')
    print(
        'Gesture Handler: lazy mount, reentry guard, scaled pan, Tap, v3, exclusive cancellation, detach, '
        'LongPress timers, release, motion failure, cancellation, duration and Tap competition OK',
        flush=True,
    )


with tempfile.TemporaryDirectory(prefix='unikit-gestures-') as temp:
    project = Path(temp) / 'app'
    project.mkdir()
    os.environ['XDG_CACHE_HOME'] = str(Path(temp) / 'cache')
    for name in ('package.json', 'bun.lock', 'index.js'):
        shutil.copyfile(ROOT / 'test/gestures' / name, project / name)
    (project / 'babel.config.js').write_text(
        "module.exports = {presets:['module:@react-native/babel-preset']};"
    )
    (project / 'app.json').write_text('{"name":"GesturesFixture"}')
    sp.run(
        ['bun', 'install', '--ignore-scripts', '--frozen-lockfile'],
        cwd=project,
        check=True,
        stdout=sp.DEVNULL,
    )
    for mode in sys.argv[1:] or ('dev', 'aot'):
        smoke(mode, str(project), 'Gestures', exercise)
