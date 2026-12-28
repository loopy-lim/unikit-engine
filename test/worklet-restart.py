import ctypes as c
from functools import partial
from pathlib import Path
import re
import shutil
import subprocess as sp
import tempfile
import time
from smoke import ROOT, focus_window, restart_surface, smoke


def exercise(out, lib, conn, env, app, *, name):
    xt = c.CDLL('libXtst.so.6')
    log = out/'host.log'

    def move(x, y):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        lib.XSync(conn, 0)

    def button(pressed):
        xt.XTestFakeButtonEvent(conn, 1, pressed, 0)
        lib.XSync(conn, 0)

    def click():
        move(120, 130)
        button(1)
        button(0)

    def wait(marker, count):
        end = time.monotonic() + 4
        while app.poll() is None and time.monotonic() < end:
            trace = log.read_text(errors='replace')
            if trace.count(marker) >= count:
                return trace
            time.sleep(.02)
        raise RuntimeError(f'Missing {marker} #{count}: {log}')

    def gesture(label, width):
        end = time.monotonic() + 3
        image = out/f'restart-pan-{epoch}-{label}.png'
        while app.poll() is None and time.monotonic() < end:
            sp.run(['import', '-window', 'root', image], env=env, check=True, timeout=5)
            row = sp.check_output(['magick', image, '-crop', '800x1+0+510', '-depth', '8', 'rgb:-'], timeout=5)
            ink = bytes.fromhex('206644')
            if row.find(ink) == 120 and row.count(ink) == width:
                return
            time.sleep(.025)
        raise RuntimeError(f'Expected Pan width {width}: {image}')

    def sample(index, count):
        time.sleep(.68)
        click()
        prefix = f'Repeat sample {index} '
        trace = wait(prefix, count)
        values = re.findall(prefix + r'(\d+,\d+,\d+/\d+,\d+,\d+)', trace)
        if len(values) != count:
            raise RuntimeError(f'Malformed repeat sample: {log}')
        return [int(num) for num in re.split('[,/]', values[-1])]

    move(120, 130)
    window = focus_window(lib, conn)
    for epoch in (1, 2, 3):
        if epoch > 1:
            restart_surface(lib, conn, app, log, epoch)
            if name == 'WorkletPad' and epoch == 2:
                button(0)
            time.sleep(.17)
        if name == 'WorkletShutdown':
            click()
            wait('Worklet round trip queued', epoch)
            time.sleep(.07)
            if log.read_text(errors='replace').count('Worklet round trip 1 result 9') != epoch - 1:
                raise RuntimeError(f'No outstanding work at restart or close: {log}')
        elif name == 'WorkletPad':
            gesture('reset', 20)
            move(80, 340)
            button(1)
            gesture('began', 35)
            move(145, 340)
            gesture('active', 50)
            if epoch != 1:
                button(0)
                gesture('released', 65)
        else:
            index = epoch - 1
            first, second = sample(index, 1), sample(index, 2)
            for i, (a, b) in enumerate(zip(first, second, strict=True)):
                if not (b > a if i % 3 == index else b == a):
                    raise RuntimeError(f'Unexpected frame or repeat activity {first} -> {second}: {log}')

    def closed():
        trace = log.read_text(errors='replace')
        stops = re.findall(r'^Stopped epoch=(\d+) pending=0 retainedEmitters=0$', trace, re.M)
        if stops != ['1', '2', '3'] or trace.count('Worklets started') != 1:
            raise RuntimeError(f'Unexpected Worklets teardown: {log}')
        if any(s in trace for s in ('UI task:', 'JS pump:', 'Worklet callback failed:', 'TurboModule NativeAnimatedModule: installed')):
            raise RuntimeError(f'Unexpected error or native Animated in standalone host: {log}')
        if trace.count('Reanimated Fabric initialized') != int(name != 'WorkletShutdown'):
            raise RuntimeError(f'Incorrect Reanimated count: {log}')
        if name == 'WorkletShutdown':
            if trace.count('Held shadow object') != 3:
                raise RuntimeError(f'Expected a captured Fabric node per surface: {log}')
            trips = re.findall(r'^Worklet round trip (.*)$|^Stopped epoch=(\d+).*$', trace, re.M)
            expected = [part for n in ('1', '2', '3') for part in ('queued', '1 result 9', n)]
            if [a or b for a, b in trips] != expected:
                raise RuntimeError(f'Lost or late Worklet callback: {log}')

    return window, closed


for name, text, source in [('WorkletShutdown', 'Worklet shutdown', 'worklet-shutdown'),
                           ('WorkletPad', 'Gesture worklet', 'gesture-worklets'),
                           ('Repeater', 'Repeater', 'worklet-restart')]:
    with tempfile.TemporaryDirectory(prefix='unikit-ui-restart-') as temp:
        project = Path(temp)
        for filename in ('package.json', 'bun.lock'):
            shutil.copyfile(ROOT/'test/gestures'/filename, project/filename)
        shutil.copyfile(ROOT/'test/reanimated/babel.config.js', project/'babel.config.js')
        shutil.copyfile(ROOT/'test'/source/'index.js', project/'index.js')
        (project/'app.json').write_text('{"name":"' + name + '"}')
        sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
        sp.run([ROOT/'bin/unikit-desktop.mjs', 'build', project], cwd=ROOT, check=True, stdout=sp.DEVNULL)
        smoke('standalone', str(project), text, partial(exercise, name=name))
        print(f'Standalone AOT: {name} across three surfaces OK', flush=True)
