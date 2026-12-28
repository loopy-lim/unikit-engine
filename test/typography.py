import ctypes as c
from pathlib import Path
import re
import shutil
import subprocess as sp
import sys
import tempfile
import time
from smoke import ROOT, smoke


def exercise(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')
    root = c.c_ulong(lib.XDefaultRootWindow(conn))
    child = c.c_ulong()
    coords = [c.c_int() for _ in range(5)]
    log = out/'host.log'

    def wait(pattern):
        end = time.monotonic()+5
        while time.monotonic() < end and app.poll() is None:
            frames = re.findall(r'^presented 800x600 A Typography (.*)$', log.read_text(errors='replace'), re.M)
            if frames and re.fullmatch(pattern, frames[-1]):
                return
            time.sleep(.04)
        raise RuntimeError(f'Unexpected line metrics or callback count: {log}')

    def move(x, y):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        lib.XSync(conn, 0)
        time.sleep(.1)

    def button(down):
        xt.XTestFakeButtonEvent(conn, 1, down, 0)
        lib.XSync(conn, 0)
        time.sleep(.1)

    def key(name, ctrl=True):
        keys = (['Control_L'] if ctrl else []) + [name]
        for down in (1, 0):
            for symbol in keys if down else reversed(keys):
                xt.XTestFakeKeyEvent(conn, lib.XKeysymToKeycode(conn, lib.XStringToKeysym(symbol.encode())), down, 0)
            lib.XSync(conn, 0)
            time.sleep(.08)

    def capture(name):
        path = out/f'{name}.png'
        sp.run(['import', '-window', 'root', path], env=env, check=True, timeout=5)
        return sp.check_output(['magick', path, '-depth', '8', 'rgb:-'], timeout=5)

    def copied(expected):
        key('c')
        value = sp.check_output([sys.executable, '-B', ROOT/'test/editor/clipboard.py'], text=True,
                                env=dict(env, GDK_BACKEND='x11', NO_AT_BRIDGE='1', GSETTINGS_BACKEND='memory'), timeout=5)
        if value != expected:
            raise RuntimeError(f'Wrong paragraph selection: {out}')

    wait('ok:2 events=1')
    before = capture('typography')

    def pixel(x, y):
        i = (800*y+x)*3
        return before[i:i+3]

    def ink(x0, y0):
        xs = [x for x in range(x0, x0+320) for y in range(y0, y0+40) if max(pixel(x, y)) < 128]
        return min(xs), max(xs)

    if not (ink(380, 70)[0] > 620 and ink(380, 120)[0] > 620 and ink(30, 300)[1] > ink(30, 250)[1] + 25):
        raise RuntimeError(f'Wrong direction or spacing: {out}')
    red = [(x, y) for x in range(380, 540) for y in range(250, 289) if pixel(x, y)[0] > 200 and pixel(x, y)[1] < 200]
    if not red or max(x for x, _ in red) >= 482 or max(y for _, y in red) - min(y for _, y in red) < 6:
        raise RuntimeError(f'Missing or overflowing run decoration: {out}')
    transitions = []
    for left in [30, 280, 530]:
        row = [pixel(x, 403)[0] < 100 for x in range(left+22, left+178)]
        transitions.append(sum(a != b for a, b in zip(row, row[1:])))
        if pixel(left+50, 430).hex() != 'eeffee' or not any(row):
            raise RuntimeError(f'Border fill incorrect: {out}')
    if not transitions[0] > transitions[1] > 4 or transitions[2] != 0:
        raise RuntimeError(f'Border patterns incorrect: {transitions} {out}')

    if pixel(56, 524).hex() != 'ffffff' or pixel(130, 524).hex() != 'aa2266' or pixel(34, 550).hex() != 'aa2266':
        raise RuntimeError(f'Non-square percentage radius is not elliptical: {out}')

    move(31, 82)
    if not lib.XQueryPointer(conn, root, c.byref(root), c.byref(child), *(c.byref(n) for n in coords)) or not child.value:
        raise RuntimeError('Missing app window')
    lib.XSetInputFocus(conn, child, 2, 0)
    button(1)
    move(320, 113)
    button(0)
    sample = 'Hello 한글 🙂\nSecond line'
    copied(sample)
    selected = capture('selected')
    if selected == before:
        raise RuntimeError(f'No selection highlight: {out}')
    move(31, 82)
    button(1)
    move(84, 82)
    button(0)
    copied('Hello')
    key('Caps_Lock', False)
    key('a')
    copied(sample)
    key('Caps_Lock', False)
    key('Escape', False)
    if capture('cleared') != before:
        raise RuntimeError(f'Selection did not clear: {out}')
    move(31, 82)
    button(1)
    move(320, 113)
    button(0)
    if capture('reselected') != selected:
        raise RuntimeError(f'Reselection failed: {out}')
    move(610, 540)
    disabled = capture('disabled')
    index = (800*540+610)*3
    if disabled[index:index+3].hex() != '112233' or disabled[:800*240*3] != before[:800*240*3]:
        raise RuntimeError(f'Selection visible on disabled paragraph: {out}')
    move(660, 30)
    if capture('enabled') != before:
        raise RuntimeError(f'Stale selection after restoring pointer events: {out}')
    button(1)
    button(0)
    wait(r'ok:[3-9] events=2')
    button(1)
    button(0)
    wait('ok:2 events=3')
    print('Typography: UTF-16 lines, reflow, decorations, direction, patterned borders, drag and GTK copy OK', flush=True)


with tempfile.TemporaryDirectory(prefix='unikit-typography-') as temp:
    project = Path(temp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(ROOT/'test/typography/index.js', project/'index.js')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"Typography"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in ('dev', 'aot'):
        smoke(mode, str(project), 'Typography', exercise)
