import ctypes as c
import re
import shutil
import sys
import subprocess as sp
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from smoke import ROOT, smoke


def exercise(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')
    log = out/'host.log'
    xt.XTestFakeMotionEvent(conn, -1, 700, 580, 0)
    lib.XDefaultRootWindow.restype = c.c_ulong
    root, child = c.c_ulong(lib.XDefaultRootWindow(conn)), c.c_ulong()
    coords = [c.c_int() for _ in range(5)]
    if not lib.XQueryPointer(conn, root, c.byref(root), c.byref(child), *(c.byref(i) for i in coords)) or not child.value:
        raise RuntimeError('Missing app window')
    lib.XSetInputFocus(conn, child, 2, 0)
    lib.XSync(conn, 0)

    class Control(c.Structure):
        _fields_ = [('click', c.c_int), ('bell', c.c_int), ('pitch', c.c_int), ('duration', c.c_int),
                    ('led', c.c_ulong), ('global_auto_repeat', c.c_int), ('auto_repeats', c.c_ubyte * 32)]
    control = Control()
    lib.XGetKeyboardControl(conn, c.byref(control))
    code = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(b'Down'))
    repeats = control.global_auto_repeat != 0 and control.auto_repeats[code >> 3] >> (code & 7) & 1
    print('autorepeat', repeats, flush=True)

    def frames():
        return [line for line in log.read_text(errors='replace').splitlines() if line.startswith('presented ')]

    def label():
        latest = frames()[-1:]
        return latest[0].split(' ', 2)[2] if latest else ''

    def settle(match):
        deadline = time.monotonic()+4
        while app.poll() is None and time.monotonic() < deadline:
            latest = frames()[-1:]
            if latest and match(latest[0]):
                print(latest[0], flush=True)
                return
            time.sleep(.04)
        raise RuntimeError(f'Missing state: {log}')

    def wait(text):
        settle(lambda line: text in line)

    def wait_re(pattern):
        settle(re.compile(pattern).search)

    @contextmanager
    def unchanged():
        time.sleep(.25)
        before, start = label(), log.stat().st_size
        yield
        time.sleep(.3)
        if app.poll() is not None:
            raise RuntimeError('Host exited during input')
        for line in log.read_bytes()[start:].decode(errors='replace').splitlines():
            if line.startswith('presented ') and line.split(' ', 2)[2] != before:
                raise RuntimeError(f'Unexpected state: {line}, expected {before}')

    def key(name='Tab', *modifiers):
        names = [*modifiers, name]
        for down in (1, 0):
            for k in names if down else reversed(names):
                code = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(k.encode()))
                if not code:
                    raise RuntimeError(k)
                xt.XTestFakeKeyEvent(conn, code, down, 0)
            lib.XSync(conn, 0)
            time.sleep(.05)

    def hold(name, seconds=.9):
        code = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(name.encode()))
        xt.XTestFakeKeyEvent(conn, code, 1, 0)
        lib.XSync(conn, 0)
        time.sleep(seconds)
        xt.XTestFakeKeyEvent(conn, code, 0, 0)
        lib.XSync(conn, 0)

    def click(x, y):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        lib.XSync(conn, 0)
        time.sleep(.05)
        for down in (1, 0):
            xt.XTestFakeButtonEvent(conn, 1, down, 0)
        lib.XSync(conn, 0)
        time.sleep(.06)

    def capture(name):
        image = out/f'{name}.png'
        sp.run(['import', '-window', str(child.value), image], env=env, check=True, timeout=5)
        return sp.check_output(['magick', image, '-depth', '8', 'rgb:-'])

    def pixel(rgb, x, y):
        pos = (y*800+x)*3
        return rgb[pos:pos+3]

    wait('Keys 0/0 0/0 e=-|- mm=0 x=0 f=none h=0 [] d=0')
    key()
    wait('Keys 0/0 0/0 e=-|- mm=0 x=0 f=Load h=0 [] d=0')
    for button, x, y in [(2, 100, 110), (1, 335, 78)]:
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        lib.XSync(conn, 0)
        time.sleep(.1)
        xt.XTestFakeButtonEvent(conn, button, 1, 0)
        lib.XSync(conn, 0)
        with unchanged():
            key('Down')
        xt.XTestFakeButtonEvent(conn, button, 0, 0)
        lib.XSync(conn, 0)
        wait('f=Load h=0')
    ring = capture('ring')
    edge = pixel(ring, 41, 130)
    if edge.hex() != '2670f0':
        raise RuntimeError('No keyboard focus indicator')
    key('Down')
    wait('Keys 40/40 0/0 e=40/40|- mm=0 x=0 f=Load')
    moved = capture('ring-moved')
    if pixel(moved, 41, 90) != edge or pixel(moved, 41, 130).hex() != '008855':
        raise RuntimeError('Focus indicator did not follow the keyboard scroll')
    key('Down')
    key('Down')
    wait('Keys 120/120 0/0 e=120/120|- mm=0 x=0 f=Load')
    key('Down')
    key('Down')
    wait('Keys 180/180 0/0 e=180/180|- mm=0 x=0 f=Load')
    key('Down')
    wait('Keys 180/180 40/40 e=180/180|40/40 mm=0 x=0 f=Load')
    key('Down')
    wait('Keys 180/180 80/80 e=180/180|80/80 mm=0 x=0 f=Load')
    key('Up')
    wait('Keys 140/140 80/80 e=140/140|80/80 mm=0 x=0 f=Load')
    key('Home')
    wait('Keys 0/0 80/80 e=0/0|80/80 mm=0 x=0 f=Load')
    key('Home')
    wait('Keys 0/0 0/0 e=0/0|0/0 mm=0 x=0 f=Load')
    key('End')
    wait('Keys 180/180 0/0 e=180/180|0/0 mm=0 x=0 f=Load')
    key('End')
    wait('Keys 180/180 380/380 e=180/180|380/380 mm=0 x=0 f=Load')
    with unchanged():
        key('End')
        key('Down')
        key('Next')
    key('Prior')
    wait('Keys 75/75 380/380 e=75/75|380/380 mm=0 x=0 f=Load')
    key('Next')
    wait('Keys 180/180 380/380 e=180/180|380/380 mm=0 x=0 f=Load')
    with unchanged():
        key('Prior', 'Shift_L')
        key('Down', 'Shift_L')
        key('Down', 'Control_L')
        key('Home', 'Control_L')
        key('Right', 'Alt_L')
        key('Left')
        key('Right')
    key('Return')
    wait('Keys 180/180 380/380 e=180/180|380/380 mm=0 x=0 f=Load h=1')
    key('space')
    wait('Keys 180/180 380/380 e=180/180|380/380 mm=0 x=0 f=Load h=2')
    for _ in range(4):
        key()
    wait_re(r'Keys (\d+)/\1 (\d+)/\2 .*mm=0 x=0 f=Type h=2 \[\] d=0')
    before = re.search(r'Keys (\d+)/\1 (\d+)/\2', label()).groups()
    key('b')
    key('d')
    wait('[bd] d=0')
    key('Home')
    key('a')
    wait('[abd] d=0')
    key('End')
    key('e')
    wait('[abde] d=0')
    key('Left')
    key('Left')
    key('c')
    wait('[abcde] d=0')
    with unchanged():
        key('Next')
        key('Prior')
        key('Down')
        key('Up')
    key('Home')
    key('x')
    wait('[xabcde] d=0')
    key('End')
    key('z')
    wait('[xabcdez] d=0')
    if re.search(r'Keys (\d+)/\1 (\d+)/\2', label()).groups() != before:
        raise RuntimeError('Editing keys scrolled an ancestor of the focused field')
    for _ in range(4):
        key('Tab', 'Shift_L')
    wait_re(r'Keys (\d+)/\1 (\d+)/\2 .*mm=0 x=0 f=Load h=2 \[xabcdez\] d=0')
    key('Home')
    wait_re(r'Keys 0/0 0/0 e=\S+ mm=0 x=0 f=Load h=2 \[xabcdez\] d=0')
    if repeats:
        hold('Down')
        wait_re(r'Keys 180/180 (\d+)/\1 e=180/180\|\1/\1 mm=0 x=0 f=Load h=2 \[xabcdez\] d=0')
        key('Home')
        wait_re(r'Keys 0/0 (\d+)/\1 e=0/0\|\1/\1 mm=0 x=0 f=Load h=2 \[xabcdez\] d=0')
        key('Home')
        wait_re(r'Keys 0/0 0/0 e=0/0\|0/0 mm=0 x=0 f=Load h=2 \[xabcdez\] d=0')
    click(110, 550)
    def disabled(y, focus='Load'):
        final = rf'\S+\|{y}/{y}' if y or repeats else r'\S+'
        wait_re(rf'Keys 0/0 {y}/{y} e={final} mm=0 x=0 f={focus} h=2 \[xabcdez\] d=1')
    disabled(0, 'none')
    key()
    disabled(0)
    for name, y in [('Down', 40), ('Next', 250), ('Next', 380), ('Prior', 170), ('End', 380), ('Home', 0)]:
        key(name)
        disabled(y)
    with unchanged():
        key('Left')
        key('Right')
        key('Up')

    click(270, 550)
    wait('Keys 0/0 0/0 0/0 e=-|-|- mm=0 x=0 f=none h=0 d=0')
    key()
    wait('Keys 0/0 0/0 0/0 e=-|-|- mm=0 x=0 f=Pick h=0 d=0')
    key('Right')
    wait('Keys 0/0 40/40 0/0 e=-|40/40|- mm=0 x=0 f=Pick')
    key('Right')
    key('Right')
    wait('Keys 0/0 120/120 0/0 e=-|120/120|- mm=0 x=0 f=Pick')
    key('Next')
    wait('Keys 193/193 120/120 0/0 e=193/193|120/120|- mm=0 x=0 f=Pick')
    key('Down')
    wait('Keys 233/233 120/120 0/0 e=233/233|120/120|- mm=0 x=0 f=Pick')
    key('End')
    wait('Keys 280/280 120/120 0/0 e=280/280|120/120|- mm=0 x=0 f=Pick')
    with unchanged():
        key('Down')
        key('Next')
        key('End')
    key('Home')
    wait('Keys 0/0 120/120 0/0 e=0/0|120/120|- mm=0 x=0 f=Pick')
    with unchanged():
        key('Up')
        key('Prior')
        key('Home')
    for _ in range(3):
        key('Left')
    wait('Keys 0/0 0/0 0/0 e=0/0|0/0|- mm=0 x=0 f=Pick')
    for expected in (40, 80, 120, 160, 200, 240, 250):
        key('Right')
        wait(f'Keys 0/0 {expected}/{expected} 0/0 e=0/0|{expected}/{expected}|- mm=0 x=0 f=Pick')
    with unchanged():
        key('Right')
    key('Left')
    wait('Keys 0/0 210/210 0/0 e=0/0|210/210|- mm=0 x=0 f=Pick h=0')
    key('Return')
    wait('Keys 0/0 210/210 0/0 e=0/0|210/210|- mm=0 x=0 f=Pick h=1')
    click(110, 550)
    wait('Keys 0/0 210/210 0/0 e=0/0|210/210|- mm=0 x=0 f=none h=1 d=1')
    key()
    wait('Keys 0/0 210/210 0/0 e=0/0|210/210|- mm=0 x=0 f=Quit h=1 d=1')
    with unchanged():
        key('Right')
        key('Left')
    key('Down')
    wait('Keys 40/40 210/210 0/0 e=40/40|210/210|- mm=0 x=0 f=Quit h=1 d=1')
    key('Home')
    wait('Keys 0/0 210/210 0/0 e=0/0|210/210|- mm=0 x=0 f=Quit h=1 d=1')
    for _ in range(2):
        key()
    wait_re(r'Keys (\d+)/\1 (\d+)/\2 (\d+)/\3 .*mm=0 x=0 f=Solo h=1 d=1')
    key('Right')
    wait_re(r'Keys 0/0 210/210 40/40 .*mm=0 x=0 f=Solo h=1 d=1')
    time.sleep(.75)
    if pixel(capture('scroll-ring'), 41, 360).hex() != '2670f0':
        raise RuntimeError('Missing fixed ScrollView focus ring after indicator expiry')
    with unchanged():
        for name in ('Down', 'Up', 'Prior', 'Next', 'Home', 'End', 'Return', 'space'):
            key(name)
    for expected in (80, 120, 160, 200):
        key('Right')
        wait_re(rf'Keys 0/0 210/210 {expected}/{expected} .*mm=0 x=0 f=Solo h=1 d=1')
    with unchanged():
        key('Right')
    key('Left')
    wait_re(r'Keys 0/0 210/210 160/160 .*mm=0 x=0 f=Solo h=1 d=1')
    key()
    wait_re(r'Keys 0/0 210/210 0/0 .*mm=0 x=0 f=Zulu h=1 d=1')
    key('Right')
    wait_re(r'Keys 0/0 210/210 40/40 .*e=\S+\|210/210\|40/40 mm=0 x=0 f=Zulu h=1 d=1')
    with unchanged():
        key('Down')
        key('End')
        key('Prior')


with tempfile.TemporaryDirectory(prefix='unikit-keyboard-scroll-') as temp:
    project = Path(temp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(ROOT/'test/keyboard-scroll/index.js', project/'index.js')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"KeyboardScroll"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in sys.argv[1:] or ('dev', 'aot'):
        smoke(mode, str(project), 'Keys', exercise, screen='960x600x24')
