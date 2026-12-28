import ctypes as c
from pathlib import Path
import re
import shutil
import subprocess as sp
import tempfile
import time
from smoke import ROOT, smoke


CASES = [
    (160, 60, 'begin failed'),
    (160, 120, 'begin down cancel failed'),
    (160, 240, 'begin down active cancel aborted failed'),
    (160, 180, 'begin down active up aborted failed'),
    (160, 420, 'begin down active move cancel aborted failed'),
    (160, 300, 'begin down active up end success'),
    (280, 180, 'begin down up failed'),
    (280, 240, 'begin down up active aborted failed'),
    (280, 420, 'begin down move cancel failed'),
    (280, 300, 'begin down up active end success'),
    (400, 360, 'begin down active cancel aborted failed'),
    (400, 300, 'begin down active up end success'),
]


def exercise(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')
    log = out/'host.log'
    for index, (y, x, expected) in enumerate(CASES, 1):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        xt.XTestFakeButtonEvent(conn, 1, 1, 0)
        lib.XSync(conn, 0)
        if y == 400:
            time.sleep(.09)
        if x in (360, 420):
            xt.XTestFakeMotionEvent(conn, -1, x+3, y, 0)
        xt.XTestFakeButtonEvent(conn, 1, 0, 0)
        lib.XSync(conn, 0)
        end = time.monotonic() + 3
        while app.poll() is None and time.monotonic() < end:
            lines = re.findall(r'^presented 800x600 A Discrete (\d+) (.*)$', log.read_text(errors='replace'), re.M)
            if lines and int(lines[-1][0]) >= index:
                break
            time.sleep(.03)
        else:
            raise RuntimeError(f'No gesture result for {x},{y}: {log}')
        if lines[-1] != (str(index), expected):
            raise RuntimeError(f'Expected {index} {expected}, got {lines[-1]} in {log}')
        print(index, expected, flush=True)
        if x in (240, 300, 360):
            image = out/f'discrete-{y}-{x}.png'
            sp.run(['import', '-window', 'root', image], env=env, check=True, timeout=5)
    trace = log.read_text(errors='replace')
    failures = re.findall(r'Worklet callback failed: (\w+)', trace)
    state = 'onGestureHandlerReanimatedStateChange'
    touch = 'onGestureHandlerReanimatedTouchEvent'
    if failures != [state, touch, state, touch, touch, touch, state, touch, state] or 'Synthetic ' in trace:
        raise RuntimeError(f'Unexpected Worklet failure reporting {failures}: {log}')


with tempfile.TemporaryDirectory(prefix='unikit-discrete-') as temp:
    project = Path(temp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'test/gestures'/name, project/name)
    shutil.copyfile(ROOT/'test/reanimated/babel.config.js', project/'babel.config.js')
    shutil.copyfile(ROOT/'test/discrete-errors/index.js', project/'index.js')
    (project/'app.json').write_text('{"name":"Discrete"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in ('dev', 'aot'):
        smoke(mode, str(project), 'Discrete', exercise)
        print('Discrete Worklets: failure ordering and recovery for LongPress and Tap OK', flush=True)
