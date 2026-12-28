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

    def move(x, y):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        lib.XSync(conn, 0)

    def button(down):
        xt.XTestFakeButtonEvent(conn, 1, down, 0)
        lib.XSync(conn, 0)

    def click(x, y):
        move(x, y)
        button(1)
        button(0)

    def focus(target):
        lib.XSetInputFocus(conn, target, 2, 0)
        lib.XSync(conn, 0)

    def check(name, a=(40, 20), b=(40, 20), widths=(20, 20, 20, 20)):
        path = out/f'{name}.png'
        end = time.monotonic() + 3
        lower = zip((40, 230, 440, 610), widths, strict=True) if widths else [(-1, 0)] * 4
        expected = (a, b, *lower)
        seen = None
        while app.poll() is None and time.monotonic() < end:
            sp.run(['import', '-window', 'root', path], env=env, check=True, timeout=5)
            rgb = sp.check_output(['magick', path, '-depth', '8', 'rgb:-'], timeout=5)
            if len(rgb) != 800*600*3:
                raise RuntimeError(f'Invalid RGB data in {path}')

            def band(y, color):
                row = rgb[y*2400:(y+1)*2400]
                ink = bytes.fromhex(color)
                return row.find(ink)//3, row.count(ink)

            seen = (band(410, '14745a'), band(450, '974196'), band(510, '206644'),
                    band(510, 'b3416c'), band(510, '574bb4'), band(510, 'b86715'))
            if seen == expected:
                return
            time.sleep(.035)
        raise RuntimeError(f'Gesture worklet expected {expected}, saw {seen} in {path}')

    move(100, 150)
    lib.XDefaultRootWindow.restype = c.c_ulong
    root, child = c.c_ulong(lib.XDefaultRootWindow(conn)), c.c_ulong()
    coords = [c.c_int() for _ in range(5)]
    if not lib.XQueryPointer(conn, root, c.byref(root), c.byref(child), *(c.byref(i) for i in coords)) or not child.value:
        raise RuntimeError('Missing app window')
    focus(child)
    check('worklet-ready')
    button(1)
    check('v2-begin', (40, 40))
    move(120, 170)
    check('v2-start', (60, 60))
    move(180, 180)
    check('v2-update', (120, 60))
    button(0)
    check('v2-end', (120, 120))
    move(480, 150)
    button(1)
    check('v3-begin', (120, 120), (40, 40))
    move(520, 180)
    check('v3-start', (120, 120), (70, 60))
    move(560, 260)
    check('v3-update', (120, 120), (150, 60))
    button(0)
    check('v3-end', (120, 120), (150, 120))
    move(100, 150)
    button(1)
    move(140, 150)
    check('v2-active', (80, 60), (150, 120))
    focus(root)
    check('worklet-cancel', (80, 100), (150, 120))
    button(0)
    focus(child)
    click(660, 45)
    check('worklet-replaced')
    click(70, 340)
    check('manual-begin-error', widths=(185, 20, 20, 20))
    click(90, 340)
    check('manual-began-end', widths=(125, 20, 20, 20))
    click(110, 340)
    check('manual-began-fail', widths=(140, 20, 20, 20))
    move(55, 340)
    button(1)
    check('manual-failed', widths=(80, 20, 20, 20))
    button(0)
    for x, name, width in ((160, 'manual-wrong-tag', 95), (180, 'manual-excess', 110)):
        move(x, 340)
        button(1)
        check(name, widths=(width, 20, 20, 20))
        button(0)
    for x, name, width in ((170, 'manual-early-end', 155), (190, 'manual-user-error', 170)):
        move(80, 340)
        button(1)
        move(145, 340)
        check(name + '-start', widths=(50, 20, 20, 20))
        move(x, 340)
        check(name, widths=(width, 20, 20, 20))
        button(0)
    move(80, 340)
    button(1)
    check('manual-start-pending', widths=(35, 20, 20, 20))
    move(155, 340)
    check('manual-start-error', widths=(170, 20, 20, 20))
    button(0)
    move(80, 340)
    button(1)
    check('manual-start', widths=(35, 20, 20, 20))
    move(103, 340)
    time.sleep(.12)
    check('manual-wait', widths=(35, 20, 20, 20))
    move(145, 340)
    check('manual-active', widths=(50, 20, 20, 20))
    button(0)
    check('manual-end', widths=(65, 20, 20, 20))
    move(280, 340)
    button(1)
    check('hook-active', widths=(65, 40, 20, 20))
    move(340, 340)
    check('hook-move', widths=(65, 60, 20, 20))
    button(0)
    check('hook-end', widths=(65, 80, 20, 20))
    click(520, 340)
    check('worklet-tapped', widths=(65, 80, 40, 20))
    move(670, 340)
    button(1)
    check('worklet-held', widths=(65, 80, 40, 40))
    button(0)
    check('worklet-released', widths=(65, 80, 40, 60))
    click(660, 45)
    check('binding-ready', widths=None)
    move(480, 150)
    button(1)
    move(520, 150)
    check('binding-active', b=(40, 60), widths=None)
    move(570, 150)
    check('binding-canceled', b=(40, 80), widths=None)
    button(0)
    click(480, 150)
    time.sleep(.1)
    check('binding-disabled', b=(40, 80), widths=None)
    click(480, 340)
    check('binding-rearmed', widths=None)
    move(440, 150)
    button(1)
    move(520, 150)
    button(0)
    time.sleep(.1)
    check('slop-preserved', widths=None)
    move(480, 150)
    button(1)
    move(520, 150)
    button(0)
    check('binding-enabled', b=(40, 100), widths=None)
    click(480, 340)
    check('slop-reset', widths=None)
    move(440, 150)
    button(1)
    move(520, 150)
    button(0)
    check('slop-cleared', b=(40, 100), widths=None)
    move(100, 150)
    button(1)
    move(140, 150)
    check('pair-start', (40, 40), (40, 100), None)
    move(200, 150)
    check('pair-move', (40, 60), (40, 100), None)
    button(0)
    check('pair-end', (40, 80), (40, 100), None)
    click(660, 45)
    check('worklet-reset')
    move(480, 150)
    button(1)
    move(480, 240)
    check('worklet-closing', b=(130, 60))
    trace = log.read_text(errors='replace')
    if not all(s in trace for s in ('Worklets Hermes created', 'Worklets started', 'Reanimated Fabric initialized',
                                    'Gesture owner and manual activation guards OK', 'Gesture binding queue limit OK',
                                    'presented 800x600 A Gesture worklet 3')):
        raise RuntimeError(f'No initialized and replaced gesture detector: {log}')
    failures = re.findall(r'Worklet callback failed: (\w+)', trace)
    expected = ['onGestureHandlerStateChange', *(['onGestureHandlerEvent'] * 3), 'onGestureHandlerStateChange']
    if failures != expected or re.search(r'Synthetic (begin|gesture|activation) failure', trace):
        raise RuntimeError(f'Unexpected Worklet callback failures: {log}')
    if trace.count('Gesture binding rejected: invalid or unsupported configuration') != 1:
        raise RuntimeError(f'Unexpected stale or invalid binding handling: {log}')
    if any(s in trace for s in ('Failed to install UI runtime bindings', 'REA_TICK ', 'X11_BUFFER ', 'SLIDE ')):
        raise RuntimeError(f'Unexpected gesture binding or frame probe: {log}')


with tempfile.TemporaryDirectory(prefix='unikit-worklet-gesture-') as temp:
    project = Path(temp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'test/gestures'/name, project/name)
    shutil.copyfile(ROOT/'test/reanimated/babel.config.js', project/'babel.config.js')
    shutil.copyfile(Path(__file__).with_suffix('')/'index.js', project/'index.js')
    (project/'app.json').write_text('{"name":"WorkletPad"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in ('dev', 'aot'):
        smoke(mode, str(project), 'Gesture worklet', exercise)
        print('Gesture Handler Worklets: v2 and v3 Pan, manual activation, Tap, LongPress, cancel and replace OK', flush=True)
        print('Gesture Worklets: SharedValue disable, rearm, simultaneous order and invalid decisions OK', flush=True)
        print('Pan Worklets: lifted pointer, early end, cancellation, callback errors and stale bindings OK', flush=True)
        print('Pan Worklets: begin and start failures, hitSlop preservation and clearing, queue limit OK', flush=True)
