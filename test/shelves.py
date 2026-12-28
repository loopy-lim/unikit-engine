import ctypes as c
from pathlib import Path
import re
import shutil
import subprocess as sp
import tempfile
import time
from smoke import ROOT, focus_window, smoke


def visible(offset, count):
    first = offset // 96
    right = offset + count * 96
    return ','.join(str(i) for i in range(first, first + count + 1)
                    if min((i + 1) * 96, right) - max(i * 96, offset) >= 96 * .6)


def check_rows(image, x, y):
    pixels = sp.check_output(['magick', image, '-depth', '8', 'rgb:-'], timeout=5)
    colors = ['bcddcc', 'dfccaa', 'baaaff', '98ccff', 'eec5c1']
    for v in range(100, 484):
        row, local = divmod(v - 100 + y, 96)
        if local < 54:
            continue
        for u in range(576):
            pos = (v * 800 + u) * 3
            expected = colors[((u + x) // 96) % 5] if row == 1 else 'f3d5df' if row % 2 else 'd8ecbf'
            actual = pixels[pos:pos+3].hex()
            if actual != expected:
                raise RuntimeError(f'Wrong {u},{v}: expected {expected}, saw {actual} in {image}')


def exercise(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')
    log = out/'host.log'

    def move(x, y):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        lib.XSync(conn, 0)

    def click(x, y=70, number=1):
        move(x, y)
        for down in (1, 0):
            xt.XTestFakeButtonEvent(conn, number, down, 0)
        lib.XSync(conn, 0)

    def wait(text):
        end = time.monotonic() + 3
        lines = []
        while app.poll() is None and time.monotonic() < end:
            lines = re.findall(r'^presented 800x600 A Shelves (.+)$', log.read_text(errors='replace'), re.M)
            if lines and lines[-1] == text:
                print(lines[-1], flush=True)
                return
            time.sleep(.035)
        raise RuntimeError(f'Expected {text}, saw {lines[-1:]}, {log}')

    def inspect(label, x, y, px, py):
        nonlocal count
        time.sleep(.9)
        image = out/f'{mode}-{label}.png'
        sp.run(['import', '-window', 'root', image], env=env, check=True, timeout=5)
        check_rows(image, x, y)
        click(px, py)
        count += 1
        row = (py - 100 + y) // 96
        token = f'C{(x + px) // 96}' if row == 1 else f'R{row}'
        inner = '-' if count == 1 else visible(x, 6)
        wait(f'{mode} {token} #{count} x={x}/{x} y={y}/{y} inner={inner} outer={visible(y, 4)}')

    move(50, 150)
    focus_window(lib, conn)
    for mode in ('Flat', 'Flash'):
        count = 0
        wait(f'{mode} ready')
        inspect('initial', 0, 0, 130, 263)
        shift = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(b'Shift_L'))
        xt.XTestFakeKeyEvent(conn, shift, 1, 0)
        click(130, 260, 5)
        xt.XTestFakeKeyEvent(conn, shift, 0, 0)
        lib.XSync(conn, 0)
        inspect('inner', 96, 0, 130, 263)
        click(130, 260, 5)
        inspect('outer', 96, 96, 130, 167)
        click(62)
        inspect('leading', 480024, 96, 25, 167)
        inspect('trailing', 480024, 96, 562, 167)
        click(192)
        inspect('clip', 480024, 144, 89, 122)
        inspect('edge', 480024, 144, 89, 149)
        click(330)
        inspect('reset', 0, 0, 80, 263)
        if mode == 'Flat':
            click(510)


with tempfile.TemporaryDirectory(prefix='unikit-shelves-') as temp:
    project = Path(temp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'test/lists'/name, project/name)
    shutil.copyfile(ROOT/'test/shelves/index.js', project/'index.js')
    (project/'app.json').write_text('{"name":"Shelves"}')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in ('dev', 'aot'):
        smoke(mode, str(project), 'Shelves', exercise)
        print('Nested FlatList and FlashList: wheel axes, exposure, clip and hits OK', flush=True)
