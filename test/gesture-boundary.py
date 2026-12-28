import ctypes as c
import os
import shutil
import subprocess as sp
import tempfile
import time
from pathlib import Path
from smoke import ROOT, smoke


def exercise(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')
    log = out / 'host.log'

    def move(x, y, pause=0.06):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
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

    def capture(name, samples):
        image = out/f'{name}.png'
        sp.run(['import', '-window', 'root', image], env=env, timeout=5, check=True)
        rgb = sp.check_output(['magick', image, '-crop', '800x600+0+0', '-depth', '8', 'rgb:-'], timeout=5)
        for x, y, color in samples:
            start = (800*y+x)*3
            if rgb[start:start+3].hex() != color:
                raise RuntimeError(f'Wrong pad at {x},{y}: {image}')

    def last_frame():
        frames = [
            line
            for line in log.read_text(errors='replace').splitlines()
            if line.startswith('presented ')
        ]
        return frames[-1] if frames else ''

    def wait(*labels):
        deadline = time.monotonic() + 5
        while app.poll() is None and time.monotonic() < deadline:
            frame = last_frame()
            if frame and all(label in frame for label in labels):
                print(frame, flush=True)
                return frame
            time.sleep(0.04)
        raise RuntimeError(f'Missing {labels}: {log}')

    move(700, 450)
    lib.XDefaultRootWindow.restype = c.c_ulong
    root, child = c.c_ulong(lib.XDefaultRootWindow(conn)), c.c_ulong()
    coords = [c.c_int() for _ in range(5)]
    if (
        not lib.XQueryPointer(conn, root, c.byref(root), c.byref(child), *(c.byref(i) for i in coords))
        or not child.value
    ):
        raise RuntimeError('Missing app window')

    lib.XSetInputFocus(conn, child, 2, 0)
    lib.XSync(conn, 0)
    time.sleep(0.06)

    wait(
        'sy=0 open=0 shift=0',
        'bt=0/0/0@0,0',
        'bp=0/0/0@0,0/0,0',
        'mt=0/0/0@0,0',
        'mp=0/0/0@0,0/0,0',
        'mv3=0/0/0/0/0@0,0',
        'dv3=0/0/0/0/0@0,0',
    )

    click(70, 98)
    wait('sy=120 open=0 shift=0')

    click(200, 280)
    wait('sy=120 open=0 shift=0', 'bt=1/1/1@80,80', 'bp=1/0/1@0,0/0,0')

    move(200, 280)
    button(1, 1)
    move(230, 295)
    move(260, 310)
    button(1, 0)
    wait('bt=2/1/2@80,80', 'bp=2/1/2@160,120/60,30')

    click(200, 98)
    wait('sy=120 open=1 shift=0')
    capture('modal-gesture', [(162, 260, '16a34a'), (170, 250, 'bbf7d0'), (175, 370, 'bae6fd'),
                              (436, 290, 'fff7ed'), (445, 290, 'fef3c7')])

    click(222, 292)
    wait(
        'open=1',
        'mt=1/1/1@60,50',
        'bt=2/1/2@80,80',
        'bp=2/1/2@160,120/60,30',
    )

    move(192, 382)
    button(1, 1)
    move(222, 397)
    move(252, 412)
    button(1, 0)
    wait(
        'open=1',
        'mp=1/1/1@90,50/60,30',
        'bt=2/1/2@80,80',
        'bp=2/1/2@160,120/60,30',
    )

    click(340, 260)
    time.sleep(0.15)
    after_backdrop = last_frame()
    for token in ('open=1', 'bt=2/1/2@80,80', 'bp=2/1/2@160,120/60,30', 'mt=1/1/1@60,50'):
        if token not in after_backdrop:
            raise RuntimeError(f'Unexpected modal backdrop state ({token}): {after_backdrop}')

    click(467, 296)
    wait(
        'open=1',
        'mv3=1/1/1/1/1@40,32',
        'bt=2/1/2@80,80',
        'bp=2/1/2@160,120/60,30',
    )

    move(467, 296)
    button(1, 1)
    move(400, 296)
    button(1, 0)
    wait(
        'open=1',
        'mv3=2/1/1/1/2@40,32',
        'bt=2/1/2@80,80',
        'bp=2/1/2@160,120/60,30',
    )

    click(560, 214)
    wait('sy=120 open=0 shift=0')

    click(200, 280)
    wait(
        'sy=120 open=0 shift=0',
        'bt=3/2/3@80,80',
        'bp=3/1/3@160,120/60,30',
    )

    click(545, 214)
    wait('shift=0', 'dv3=1/1/1/1/1@40,32')

    click(335, 98)
    wait('shift=120')
    capture('shifted', [(150, 235, 'dbeafe'), (545, 214, 'ffffff'), (643, 198, 'ede9fe')])
    click(545, 214)

    click(665, 214)
    wait('shift=120', 'dv3=2/2/2/2/2@40,32')

    move(665, 214)
    button(1, 1)
    move(560, 214)
    button(1, 0)
    wait('shift=120', 'dv3=3/2/2/2/3@40,32')

    print(
        'Gesture Boundary: Modal coordinate reset, hidden ancestor isolation, recovery, '
        'and v3 transformed child hit geometry OK',
        flush=True,
    )


with tempfile.TemporaryDirectory(prefix='unikit-gesture-boundary-') as temp:
    project = Path(temp) / 'app'
    project.mkdir()
    os.environ['XDG_CACHE_HOME'] = str(Path(temp) / 'cache')
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT / 'test/gestures' / name, project / name)
    shutil.copyfile(Path(__file__).with_suffix('') / 'index.js', project / 'index.js')
    (project / 'babel.config.js').write_text(
        "module.exports = {presets:['module:@react-native/babel-preset']};"
    )
    (project / 'app.json').write_text('{"name":"BoundaryFixture"}')
    sp.run(
        ['bun', 'install', '--ignore-scripts', '--frozen-lockfile'],
        cwd=project,
        check=True,
        stdout=sp.DEVNULL,
    )
    for mode in ('dev', 'aot'):
        smoke(mode, str(project), 'Boundary', exercise)
