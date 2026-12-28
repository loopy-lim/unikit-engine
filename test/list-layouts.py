import ctypes as c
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

    def click(x, y, button=1):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        lib.XSync(conn, 0)
        time.sleep(.05)
        for pressed in (1, 0):
            xt.XTestFakeButtonEvent(conn, button, pressed, 0)
        lib.XSync(conn, 0)

    def wait(label):
        deadline = time.monotonic()+5
        while app.poll() is None and time.monotonic() < deadline:
            frames = [s for s in log.read_text(errors='replace').splitlines() if s.startswith('presented ')]
            if frames and f'Layouts {label}' in frames[-1]:
                print(frames[-1], flush=True)
                return
            time.sleep(.05)
        raise RuntimeError(f'Missing {label}: {log}')

    def capture(name):
        time.sleep(.65)
        path = out/f'{name}.png'
        sp.run(['import', '-window', 'root', path], env=env, check=True, timeout=5)
        rgb = sp.check_output(['magick', path, '-depth', '8', 'rgb:-'])
        def check(x, y, expected):
            pos = (800*(100+y)+x)*3
            if rgb[pos:pos+3].hex() != expected:
                raise RuntimeError(f'{path}: {x},{y} expected {expected}, got {rgb[pos:pos+3].hex()}')
        return check

    wait('Sections ready')
    click(400, 280, 5)
    check = capture('pinned')
    for y in range(48):
        check(500, y, '339966')
    click(500, 120)
    wait('Sections H0 y=96')
    click(300, 70)
    check = capture('push')
    for y in range(72):
        check(500, y, '339966' if y < 24 else 'ee7722')
    click(500, 135)
    wait('Sections H1 y=456')
    click(400, 280, 5)
    check = capture('switched')
    for y in range(48):
        check(500, y, 'ee7722')
    click(500, 115)
    wait('Sections H1 y=552')
    for mode in ('Grid', 'FlashGrid'):
        click(100, 70)
        wait(f'{mode} ready')
        for start, offset in [(0, 0), (6, 96), (6000, 96000)]:
            if start == 6:
                click(400, 280, 5)
            if start == 6000:
                click(300, 70)
            check = capture(f'{mode}-{start}')
            for row in range(10):
                for col in range(3):
                    item = start+row*3+col
                    for y in range(row*48, (row+1)*48):
                        check(col*240+200, y, ['eeddcc', 'ddeeff', '88ddcc', 'bb99aa'][item%4])
            for col in range(3):
                click(col*240+200, 124)
                wait(f'{mode} R{start+col} y={offset}')

    for mode in ('Masonry', 'Balanced', 'Spans'):
        click(100, 70)
        wait(f'{mode} ready')
        columns = [[], [], []]
        for item in range(120):
            height = [40, 64, 56, 32][item%4]
            span = 2 if mode == 'Spans' and item % 9 == 0 else 1
            if mode == 'Masonry':
                left = item % 3
            elif span == 1:
                left = min(range(3), key=lambda i: len(columns[i]))
            else:
                left = min(range(2), key=lambda i: abs(len(columns[i])-len(columns[i+1])))
            group = columns[left:left+span]
            top = max(map(len, group))
            for column in group:
                column.extend([None]*(top-len(column)) + [item]*height)
        hits = 0
        for offset in (0, 96, 576):
            if offset == 96:
                click(400, 280, 5)
            elif offset == 576:
                click(300, 70)
            check = capture(f'{mode}-{offset}')
            for col, column in enumerate(columns):
                x = col*240+200
                for y in range(480):
                    item = column[offset+y]
                    check(x, y, 'ffffff' if item is None else ['eeddcc', 'ddeeff', '88ddcc', 'bb99aa'][item%4])
                target = next(y for y in range(20, 120) if column[offset+y] is not None)
                click(x, 100+target)
                hits += 1
                wait(f'{mode} R{column[offset+target]} y={offset} hit={hits}')

    click(100, 70)
    wait('Inverted ready')
    check = capture('inverted-start')
    check(500, 10, 'eeddcc')
    check(500, 470, '339966')
    click(500, 110)
    wait('Inverted R8 y=0')
    for button, offset, header in [(4, 96, 1), (None, 552, 2), (5, 456, 1)]:
        if button:
            click(400, 280, button)
        else:
            click(300, 70)
        check = capture(f'inverted-{offset}')
        top = 24 if offset == 456 else 0
        for y in range(top, top+48):
            check(500, y, 'ee7722' if header%2 else '339966')
        click(500, 110+top)
        wait(f'Inverted H{header} y={offset}')


with tempfile.TemporaryDirectory(prefix='unikit-layouts-') as temp:
    project = Path(temp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'test/lists'/name, project/name)
    shutil.copyfile(ROOT/'test/list-layouts/index.js', project/'index.js')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"Layouts"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in sys.argv[1:] or ('dev', 'aot'):
        smoke(mode, str(project), 'Layouts', exercise)
