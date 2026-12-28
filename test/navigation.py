import ctypes as c
from contextlib import contextmanager
import shutil
import subprocess as sp
import tempfile
import time
from pathlib import Path
from smoke import ROOT, smoke


def exercise(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')
    log = out/'host.log'
    xt.XTestFakeMotionEvent(conn, -1, 100, 125, 0)
    lib.XDefaultRootWindow.restype = c.c_ulong
    root, child = c.c_ulong(lib.XDefaultRootWindow(conn)), c.c_ulong()
    coords = [c.c_int() for _ in range(5)]
    if not lib.XQueryPointer(conn, root, c.byref(root), c.byref(child), *(c.byref(i) for i in coords)) or not child.value:
        raise RuntimeError('Missing app window')
    lib.XSetInputFocus(conn, child, 2, 0)
    lib.XSync(conn, 0)

    def wait(text):
        deadline = time.monotonic()+4
        while app.poll() is None and time.monotonic() < deadline:
            frames = [line for line in log.read_text(errors='replace').splitlines() if line.startswith('presented ')]
            if frames and text in frames[-1]:
                print(frames[-1], flush=True)
                return
            time.sleep(.04)
        raise RuntimeError(f'Missing {text}: {log}')

    @contextmanager
    def unchanged(expected):
        start = log.stat().st_size
        yield
        time.sleep(.3)
        frames = log.read_bytes()[start:].decode(errors='replace').splitlines()
        for frame in frames:
            if frame.startswith('presented ') and expected not in frame:
                raise RuntimeError(f'Unexpected state: {frame}')
        if app.poll() is not None:
            raise RuntimeError('Host exited during input')

    def resize(width, height):
        start = log.stat().st_size
        lib.XResizeWindow(conn, child, width, height)
        lib.XSync(conn, 0)
        deadline = time.monotonic() + 4
        while time.monotonic() < deadline:
            if f'presented {width}x{height} Axes'.encode() in log.read_bytes()[start:]:
                return
            time.sleep(.04)
        raise RuntimeError('Resize not presented')

    def key(name='Tab', reverse=False):
        names = ['Shift_L', name] if reverse else [name]
        for down in (1, 0):
            for k in names if down else reversed(names):
                code = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(k.encode()))
                if not code:
                    raise RuntimeError(k)
                xt.XTestFakeKeyEvent(conn, code, down, 0)
            lib.XSync(conn, 0)
            time.sleep(.05)

    def wheel(button):
        for down in (1, 0):
            xt.XTestFakeButtonEvent(conn, button, down, 0)
        lib.XSync(conn, 0)

    def capture(name):
        image = out/f'{name}.png'
        sp.run(['import', '-window', str(child.value), image], env=env, check=True, timeout=5)
        return sp.check_output(['magick', image, '-depth', '8', 'rgb:-'])

    def move(x, y, pause=.06):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        lib.XSync(conn, 0)
        time.sleep(pause)

    def button(down, number=1):
        xt.XTestFakeButtonEvent(conn, number, down, 0)
        lib.XSync(conn, 0)
        time.sleep(.06)

    wait('Nav - - none')
    wheel(5)
    wait('Nav 96/120/280 - none')
    wheel(5)
    wait('Nav 160/120/280 32/240/400 none')
    wheel(4)
    wait('Nav 64/120/280 32/240/400 none')
    wheel(4)
    wait('Nav 0/120/280 0/240/400 none')
    move(200, 200)
    button(1, 2)
    move(200, 20)
    wait('Nav 160/120/280 20/240/400 none')
    move(200, 10)
    wait('Nav 160/120/280 30/240/400 none')
    move(200, 200)
    wait('Nav 0/120/280 0/240/400 none')
    time.sleep(.15)
    button(0, 2)
    key()
    wait('first 0 [] blur=0')
    key()
    wait('Nav 50/120/280 0/240/400 nested 0 [] blur=1')
    key('x')
    wait('nested 0 [x] blur=1')
    capture('nested')
    key()
    wait('128/240/400 button 0 [x] blur=2 dom=- at=50/128')
    ring = capture('button')
    key('Return')
    wait('button 1 [x] blur=2 dom=50/128')
    key('space')
    wait('button 2 [x] blur=2')
    key()
    wait('last 2 [x] blur=3')
    plain = capture('last')
    region = slice(292*2400, 340*2400)
    if ring[region] == plain[region]:
        raise RuntimeError('No keyboard focus indicator')
    key()
    wait('first 2 [x] blur=4')
    key(reverse=True)
    wait('last 2 [x] blur=5')
    key(reverse=True)
    wait('button 2 [x] blur=6')
    key(reverse=True)
    wait('50/120/280 80/240/400 nested 2 [x] blur=7 dom=50/128 at=50/80')
    key()
    wait('button 2 [x] blur=8')
    key('Return')
    wait('button 3 [x] blur=9')
    key('space')
    key()
    wait('first 3 [x] blur=9')
    key(reverse=True)
    wait('last 3 [x] blur=10')
    key(reverse=True)
    wait('nested 3 [x] blur=11')

    def click(x, y=60):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        lib.XSync(conn, 0)
        time.sleep(.05)
        wheel(1)

    click(100, 470)
    wait('Axes - - read=- hits=0')
    click(100, 470)
    wait('Axes 25/0/300/600 -')
    click(70)
    wait('Axes 125/0/300/600 -')
    rgb = capture('horizontal')
    for x, expected in [(114, 'ff9900'), (115, '008855')]:
        pos = (165*800+x)*3
        if rgb[pos:pos+3].hex() != expected:
            raise RuntimeError('Horizontal paint mismatch')
    click(170)
    wait('Axes 300/0/300/600 -')
    click(290, 170)
    wait('read=300 hits=1')
    click(270)
    wait('Axes 0/0/300/600 -')
    xt.XTestFakeMotionEvent(conn, -1, 110, 170, 0)
    shift = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(b'Shift_L'))
    xt.XTestFakeKeyEvent(conn, shift, 1, 0)
    lib.XSync(conn, 0)
    time.sleep(.08)
    wheel(5)
    xt.XTestFakeKeyEvent(conn, shift, 0, 0)
    lib.XSync(conn, 0)
    wait('Axes 96/0/300/600 -')
    key()
    wait('Axes 300/0/300/600 - read=300')
    capture('horizontal-focus')
    key('Return')
    wait('read=300 hits=2')
    click(370)
    wait('Axes 300/0/300/600 0/250')
    click(470)
    wait('Axes 300/0/300/600 0/75')
    move(290, 175)
    button(1, 2)
    move(390, 175)
    wait('Axes 200/0/300/600 0/75 read=300 hits=2')
    time.sleep(.15)
    with unchanged('Axes 200/0/300/600 0/75 read=300 hits=2'):
        button(0, 2)
    click(170)
    wait('Axes 300/0/300/600 0/75 read=300 hits=2')
    move(140, 340)
    button(1, 2)
    move(140, 310)
    wait('Axes 300/0/300/600 0/105 read=300 hits=2')
    lib.XSetInputFocus(conn, root, 2, 0)
    lib.XSync(conn, 0)
    time.sleep(.1)
    with unchanged('Axes 300/0/300/600 0/105 read=300 hits=2'):
        move(140, 250)
        button(0, 2)
    lib.XSetInputFocus(conn, child, 2, 0)
    lib.XSync(conn, 0)
    click(470)
    wait('Axes 300/0/300/600 0/75 read=300 hits=2')
    move(140, 340)
    button(1, 2)
    move(140, 250)
    wait('Axes 300/0/300/600 0/165 read=300 hits=2')
    time.sleep(.15)
    button(0, 2)
    move(140, 340)
    button(1, 2)
    move(140, 300, .02)
    button(0, 2)
    wait('Axes 300/0/300/600 0/250 read=300 hits=2')
    click(470)
    wait('Axes 300/0/300/600 0/75 read=300 hits=2')
    time.sleep(.85)
    move(290, 210)
    time.sleep(.8)
    hover = capture('hover')
    pos = (216*800+290)*3
    if hover[pos:pos+3].hex() == '243860':
        raise RuntimeError('Hover failed to reveal thumb')
    xt.XTestFakeKeyEvent(conn, shift, 1, 0)
    button(1)
    time.sleep(.8)
    held = capture('held')
    pos = (216*800+290)*3
    if held[pos:pos+3].hex() == '243860':
        raise RuntimeError('Held thumb expired')
    move(241, 216)
    wait('Axes 200/0/300/600 0/75 read=300 hits=2')
    xt.XTestFakeKeyEvent(conn, shift, 0, 0)
    lib.XSync(conn, 0)
    move(70, 215)
    wait('Axes 0/0/300/600 0/75 read=300 hits=2')
    move(400, 215)
    wait('Axes 300/0/300/600 0/75 read=300 hits=2')
    move(290, 216)
    with unchanged('hits=2 enabled=true'):
        button(0)
    button(1)
    move(241, 216)
    wait('Axes 200/0/300/600 0/75 read=300 hits=2')
    resize(640, 480)
    with unchanged('Axes 200/0/300/600 0/75 read=300 hits=2'):
        button(0)
        move(70, 215)
    resize(800, 600)
    click(170)
    wait('Axes 300/0/300/600 0/75 read=300 hits=2')
    click(670)
    move(330, 285)
    button(1)
    move(850, 300)
    move(336, 380)
    wait('Axes 300/0/300/600 0/250')
    move(336, 230)
    wait('Axes 300/0/300/600 0/0 ')
    lib.XSetInputFocus(conn, root, 2, 0)
    lib.XSync(conn, 0)
    time.sleep(.1)
    with unchanged('Axes 300/0/300/600 0/0 '):
        move(336, 330)
        button(0)
    lib.XSetInputFocus(conn, child, 2, 0)
    lib.XSync(conn, 0)
    click(470)
    wait('Axes 300/0/300/600 0/75 ')
    move(336, 285)
    button(1)
    move(850, 380)
    wait('Axes 300/0/300/600 0/250 ')
    with unchanged('Axes 300/0/300/600 0/250 '):
        button(0)
        move(336, 230)
    click(470)
    wait('Axes 300/0/300/600 0/75 ')
    click(570)
    wait('enabled=false')
    click(70)
    wait('Axes 125/0/300/600 0/75')
    time.sleep(.85)
    hidden = capture('expired')
    click(670)
    time.sleep(.15)
    flashed = capture('flash')
    pos = (216*800+180)*3
    if hidden[pos:pos+3].hex() != '008855' or flashed[pos:pos+3] == hidden[pos:pos+3]:
        raise RuntimeError('Horizontal indicator did not flash')
    if flashed[250*2400:350*2400] != hidden[250*2400:350*2400]:
        raise RuntimeError('Disabled indicator was drawn')
    with unchanged('Axes 125/0/300/600 0/75 read=300 hits=2 enabled=false'):
        move(180, 216)
        button(1)
        move(310, 216)
        button(0)
    time.sleep(.8)
    if capture('restored') != hidden:
        raise RuntimeError('Indicator did not disappear')

    click(100, 470)
    wait('Pages 0/0 x=0 start')
    move(120, 180)
    button(1, 2)
    xt.XTestFakeKeyEvent(conn, shift, 1, 0)
    move(120, 145)
    wait('Pages 35/0 x=0 start')
    xt.XTestFakeKeyEvent(conn, shift, 0, 0)
    key('Escape')
    wait('Pages 0/0 x=0 start')
    with unchanged('Pages 0/0 x=0 start'):
        move(120, 100)
        button(0, 2)
    move(120, 135)
    for direction, expected in [(5, 120), (5, 240), (5, 280), (4, 240), (5, 280)]:
        wheel(direction)
        wait(f'Pages {expected}/0 x=0 start')
    page = capture('page-edge')
    for y, color in [(159, '243860'), (160, 'ffeedd')]:
        pos = (y*800+120)*3
        if page[pos:pos+3].hex() != color:
            raise RuntimeError('Wrong partial page boundary')
    wheel(5)
    wait('Pages 280/96 x=0 start')
    for alignment, offset in [('start', 120), ('center', 30), ('end', 60)]:
        if alignment != 'start':
            click(100, 470)
            wait(f'Pages 280/96 x=0 {alignment}')
        move(120, 365)
        xt.XTestFakeKeyEvent(conn, shift, 1, 0)
        lib.XSync(conn, 0)
        time.sleep(.06)
        wheel(5)
        xt.XTestFakeKeyEvent(conn, shift, 0, 0)
        lib.XSync(conn, 0)
        wait(f'Pages 280/96 x={offset} {alignment}')
        if alignment == 'start':
            move(240, 365)
            button(1, 2)
            move(140, 365, .02)
            button(0, 2)
            wait('Pages 280/96 x=240 start')
            with unchanged('Pages 280/96 x=240 start'):
                time.sleep(.12)
    for policy, steps in [('fixed', [80, 245, 390, 500]), ('free', [48, 80, 245, 390, 438])]:
        click(270, 470)
        wait(f'Pages 280/96 x=0 end {policy}')
        move(120, 365)
        xt.XTestFakeKeyEvent(conn, shift, 1, 0)
        lib.XSync(conn, 0)
        time.sleep(.06)
        for offset in steps:
            wheel(5)
            wait(f'Pages 280/96 x={offset} end {policy}')
        wheel(4)
        wait(f'Pages 280/96 x=390 end {policy}')
        xt.XTestFakeKeyEvent(conn, shift, 0, 0)
        lib.XSync(conn, 0)
    move(100, 355)
    button(1, 2)
    move(205, 355)
    wait('Pages 280/96 x=285 end free')
    time.sleep(.15)
    button(0, 2)
    wait('Pages 280/96 x=245 end free')


with tempfile.TemporaryDirectory(prefix='unikit-navigation-') as temp:
    project = Path(temp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(ROOT/'test/navigation/index.js', project/'index.js')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"Navigation"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in ('dev', 'aot'):
        smoke(mode, str(project), 'Nav', exercise, screen='960x600x24')
