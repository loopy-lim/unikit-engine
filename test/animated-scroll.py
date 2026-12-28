import ctypes as c
from pathlib import Path
import shutil
import subprocess as sp
import tempfile
import time
from smoke import ROOT, smoke


def exercise(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')

    def move(y, x=140):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        lib.XSync(conn, 0)

    def button(down, key=2):
        xt.XTestFakeButtonEvent(conn, key, down, 0)
        lib.XSync(conn, 0)

    def check(name, y, phase, marker_y=None):
        expected = 40 + (y if marker_y is None else marker_y), 20 + phase*20, (380 if y <= 280 else 920) - y
        path = out/f'{name}.png'
        end = time.monotonic()+3
        seen = None
        while app.poll() is None and time.monotonic() < end:
            sp.run(['import', '-window', 'root', path], env=env, check=True, timeout=5)
            rgb = sp.check_output(['magick', path, '-depth', '8', 'rgb:-'], timeout=5)
            row = rgb[505*2400:506*2400]
            green = bytes.fromhex('14745a')
            red = bytes.fromhex('cb5034')
            stripe = next((v for v in range(100, 460) if rgb[(v*800+80)*3:(v*800+81)*3] == red), None)
            seen = row.find(green)//3, row.count(green), stripe
            if seen == expected:
                return
            time.sleep(.03)
        raise RuntimeError(f'Worklet (x, width, stripe) expected {expected}, saw {seen} in {path}')

    def replace(revision):
        move(130, 480)
        button(1, 1)
        button(0, 1)
        end = time.monotonic()+4
        while app.poll() is None and time.monotonic() < end:
            if f'presented 800x600 A Scroll worklet {revision}' in (out/'host.log').read_text(errors='replace'):
                return
            time.sleep(.03)
        raise RuntimeError(f'Missing replacement {revision}: {out}')

    check('scroll-start', 0, 0)
    move(350)
    button(1)
    for y in (24, 48, 72):
        move(350-y)
        check(f'drag-{y}', y, 1)
    time.sleep(.15)
    button(0)
    check('drag-ended', 72, 2)
    move(390)
    button(1)
    time.sleep(.04)
    move(190)
    time.sleep(.02)
    button(0)
    check('coast-ended', 540, 4)
    replace(1)
    check('same-scroller', 540, 4)
    move(310)
    button(1)
    move(350)
    check('unsubscribed', 500, 4, 540)
    time.sleep(.15)
    button(0)
    check('still-unsubscribed', 500, 4, 540)
    replace(2)
    check('new-scroller', 0, 4, 540)
    move(350)
    button(1)
    move(290)
    check('resubscribed', 60, 1)
    time.sleep(.15)
    button(0)
    check('fresh-end', 60, 2)
    move(350)
    button(1)
    move(322)
    check('scroll-error', 88, 1, 60)
    move(300)
    check('scroll-recovered', 110, 1)
    time.sleep(.15)
    button(0)
    check('scroll-recovered-end', 110, 2)
    trace = (out/'host.log').read_text(errors='replace')
    errors = [s for s in trace.splitlines() if s.startswith('Worklet callback failed:')]
    if errors != ['Worklet callback failed: onScroll'] or 'Synthetic scroll failure' in trace:
        raise RuntimeError(f'Unexpected scroll callback error report: {out}')


with tempfile.TemporaryDirectory(prefix='unikit-animated-scroll-') as temp:
    project = Path(temp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(ROOT/'test/reanimated/babel.config.js', project/'babel.config.js')
    shutil.copyfile(Path(__file__).with_suffix('')/'index.js', project/'index.js')
    (project/'app.json').write_text('{"name":"AnimatedScroll"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in ('dev', 'aot'):
        smoke(mode, str(project), 'Scroll worklet', exercise)
        print('Reanimated scroll: unthrottled offsets, drag, momentum and remount OK', flush=True)
