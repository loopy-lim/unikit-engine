import ctypes as c
import re
import shutil
import subprocess as sp
import sys
import tempfile
import time
from pathlib import Path
from smoke import ROOT, smoke

SECRET = 'hunter2'
COPIED = 'a😀b\nc'
FRAME = re.compile(r'^presented 800x600 (.*)$')
BOX = (238, 238, 238)


def exercise(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')
    log = out/'host.log'
    home = out/'gtk'
    (home/'run').mkdir(mode=0o700, parents=True)
    gtk = [sys.executable, '-B', ROOT/'test/editor/clipboard.py']
    gtk_env = dict(env, GDK_BACKEND='x11', NO_AT_BRIDGE='1', GSETTINGS_BACKEND='memory',
                   HOME=str(home), XDG_CONFIG_HOME=str(home/'config'), XDG_RUNTIME_DIR=str(home/'run'))

    def latest():
        frames = [m.group(1) for m in map(FRAME.match, log.read_text(errors='replace').splitlines()) if m]
        return frames[-1] if frames else ''

    def step(name):
        print(f'text-modes {name}', flush=True)

    def wait(state):
        end = time.monotonic()+5
        while app.poll() is None and time.monotonic() < end:
            if state in latest():
                return
            time.sleep(.04)
        raise RuntimeError(f'State not reached: {log}')

    def settled(state):
        time.sleep(.3)
        if state not in latest():
            raise RuntimeError(f'Unexpected state: {log}')

    def key(name, modifier=None):
        keys = modifier.split('+') + [name] if modifier else [name]
        for down in (1, 0):
            for k in keys if down else reversed(keys):
                code = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(k.encode()))
                if not code:
                    raise RuntimeError('Unknown key symbol')
                xt.XTestFakeKeyEvent(conn, code, down, 0)
            lib.XSync(conn, 0)
            if down:
                time.sleep(.035)
        time.sleep(.09)

    def move(x, y):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        lib.XSync(conn, 0)
        time.sleep(.07)

    lib.XDefaultRootWindow.restype = c.c_ulong
    root, child = c.c_ulong(lib.XDefaultRootWindow(conn)), c.c_ulong()
    coords = [c.c_int() for _ in range(5)]

    def click(x, y, focus=False):
        move(x, y)
        if focus:
            if not lib.XQueryPointer(conn, root, c.byref(root), c.byref(child), *(c.byref(n) for n in coords)) or not child.value:
                raise RuntimeError('No window under pointer')
            lib.XSetInputFocus(conn, child, 2, 0)
            lib.XSync(conn, 0)
        for down in (1, 0):
            xt.XTestFakeButtonEvent(conn, 1, down, 0)
        lib.XSync(conn, 0)
        time.sleep(.35 if focus else .25)

    def capture(name, x, y, w, h):
        move(795, 595)
        image = out/f'{name}.png'
        sp.run(['import', '-window', 'root', image], env=env, check=True, timeout=5)
        return sp.check_output(['magick', image, '-crop', f'{w}x{h}+{x}+{y}', '-depth', '8', 'rgb:-'], timeout=5)

    def ink(raw, w, x, y, width, height):
        return sum(1 for row in range(y, y+height) for col in range(x, x+width)
                   if max(abs(raw[(row*w+col)*3+i]-BOX[i]) for i in range(3)) > 24)

    def clipboard():
        return sp.check_output(gtk, env=gtk_env, text=True, timeout=5)

    def paste_from_peer(text):
        peer = sp.Popen(gtk+[text], env=gtk_env, stdout=sp.PIPE, text=True)
        try:
            if peer.stdout.readline().strip() != 'ready':
                raise RuntimeError('GTK clipboard not ready')
            key('v', 'Control_L')
            time.sleep(.15)
        finally:
            peer.terminate()
            peer.wait(timeout=5)

    wait('A="" 0:0 E0 S0 B0')
    click(90, 138, focus=True)
    step('wrap')
    for k in ('m', 'm', 'space', 'm', 'm'):
        key(k)
    wait('A="mm mm" 5:5 E0 S0 B0')
    key('Up')
    wait('A="mm mm" 2:2 E0 S0 B0')
    key('Up')
    wait('A="mm mm" 0:0 E0 S0 B0')
    key('Down')
    wait('A="mm mm" 5:5 E0 S0 B0')
    key('Home')
    wait('A="mm mm" 3:3 E0 S0 B0')
    key('Up')
    wait('A="mm mm" 0:0 E0 S0 B0')
    key('Down')
    wait('A="mm mm" 3:3 E0 S0 B0')
    key('End')
    wait('A="mm mm" 5:5 E0 S0 B0')
    key('Home', 'Control_L')
    wait('A="mm mm" 0:0 E0 S0 B0')
    wrapped = capture('wrapped', 40, 96, 100, 84)
    key('End', 'Control_L')
    wait('A="mm mm" 5:5 E0 S0 B0')
    for region in ((12, 18, 52, 20), (12, 49, 46, 20)):
        if not ink(wrapped, 100, *region):
            raise RuntimeError('Wrapped text did not render two rows')
    step('scroll')
    for k in ('Return', 'c', 'd'):
        key(k)
    wait('A="mm mm\\ncd" 8:8 E1 S0 B0')
    key('Home', 'Control_L')
    wait('A="mm mm\\ncd" 0:0 E1 S0 B0')
    top = capture('top', 40, 96, 100, 84)
    key('End', 'Control_L')
    wait('A="mm mm\\ncd" 8:8 E1 S0 B0')
    bottom = capture('bottom', 40, 96, 100, 84)
    if not ink(top, 100, 44, 50, 14, 20) or ink(bottom, 100, 44, 50, 14, 20):
        raise RuntimeError('Multiline input did not scroll the caret row into view')
    if not ink(bottom, 100, 12, 53, 46, 15):
        raise RuntimeError('Last row is not visible after scrolling')
    step('rows')
    key('Home')
    wait('A="mm mm\\ncd" 6:6 E1 S0 B0')
    key('Up')
    wait('A="mm mm\\ncd" 3:3 E1 S0 B0')
    key('Down')
    wait('A="mm mm\\ncd" 6:6 E1 S0 B0')
    key('End')
    key('Return', 'Shift_L')
    wait('A="mm mm\\ncd\\n" 9:9 E2 S0 B0')
    key('BackSpace')
    wait('A="mm mm\\ncd" 8:8 E2 S0 B0')
    step('paste')
    key('a', 'Control_L')
    paste_from_peer('x\r\ny\n')
    wait('A="x\\ny\\n" 4:4 E2 S0 B0')
    for arrow, state in (('Up', '2:2'), ('Up', '0:0'), ('Down', '2:2'), ('Down', '4:4')):
        key(arrow)
        wait(f'A="x\\ny\\n" {state} E2 S0 B0')
    step('utf16')
    key('a', 'Control_L')
    paste_from_peer('a😀b\nc')
    wait('A="a😀b\\nc" 6:6 E2 S0 B0')
    for name, state in (('Home', '5:5'), ('Left', '4:4'), ('Left', '3:3'), ('Left', '1:1'), ('Right', '3:3'),
                        ('Up', '0:0'), ('Down', '6:6')):
        key(name)
        wait(f'A="a😀b\\nc" {state} E2 S0 B0')
    key('BackSpace')
    key('BackSpace')
    wait('A="a😀b" 4:4 E2 S0 B0')
    key('z', 'Control_L')
    wait('A="a😀b\\nc" 6:6 E2 S0 B0')
    key('a', 'Control_L')
    key('c', 'Control_L')
    wait('A="a😀b\\nc" 0:6 E2 S0 B0')
    if clipboard() != COPIED:
        raise RuntimeError('Multiline copy did not reach the clipboard')
    step('submit')
    click(260, 138)
    key('x')
    wait('B="x" 1:1 E0 S0 B0')
    key('Return')
    wait('B="x" 1:1 E1 S1 B1')
    click(260, 138)
    key('Return', 'Shift_L')
    key('y')
    wait('B="x\\ny" 3:3 E2 S1 B1')
    click(480, 138)
    key('y')
    wait('C="y" 1:1 E0 S0 B0')
    key('Return')
    wait('C="y" 1:1 E1 S1 B0')
    key('z')
    wait('C="yz" 2:2 E1 S1 B0')
    key('Return', 'Shift_L')
    wait('C="yz\\n" 3:3 E2 S1 B0')
    step('secure')
    click(190, 230)
    for k in SECRET:
        key(k)
    wait('P7ok 7:7 Q0 F1')
    typing = capture('secure-focused', 40, 200, 300, 60)
    click(400, 30)
    wait('P7ok 7:7 Q1 F1')
    masked = capture('secure-blurred', 40, 200, 300, 60)
    if typing == masked:
        raise RuntimeError('Secure input shows no caret while focused')
    if masked != capture('bullets7', 360, 200, 300, 60):
        raise RuntimeError('Secure input is not masked')
    click(190, 230)
    wait('P7ok 7:7 Q1 F2')
    key('Left', 'Control_L')
    wait('P7ok 6:6 Q1 F2')
    key('Right', 'Control_L')
    wait('P7ok 7:7 Q1 F2')
    key('a', 'Control_L')
    key('c', 'Control_L')
    wait('P7ok 0:7 Q1 F2')
    if clipboard() != COPIED:
        raise RuntimeError('Secure copy changed the clipboard')
    key('x', 'Control_L')
    settled('P7ok 0:7 Q1 F2')
    if clipboard() != COPIED:
        raise RuntimeError('Secure cut changed the clipboard')
    key('z', 'Control_L')
    settled('P7ok 0:7 Q1 F2')
    key('Right')
    wait('P7ok 7:7 Q1 F2')
    key('q')
    wait('P8no 8:8 Q1 F2')
    key('z', 'Control_L')
    settled('P8no 8:8 Q1 F2')
    key('BackSpace')
    wait('P7ok 7:7 Q1 F2')
    key('a', 'Control_L')
    paste_from_peer('ab😀')
    wait('P4yes 4:4 Q1 F2')
    click(400, 30)
    wait('P4yes 4:4 Q2 F2')
    if capture('secure-pasted', 40, 200, 300, 60) != capture('bullets4', 40, 280, 300, 60):
        raise RuntimeError('Secure paste is not masked per UTF-16 unit')
    if SECRET in log.read_text(errors='replace'):
        raise RuntimeError('Secret appeared in diagnostics')
    step('controlled rejection and native text commands')
    before = capture('fixed', 40, 370, 240, 60)
    click(160, 398)
    key('x')
    wait('R4 Ustart')
    click(400, 30)
    if capture('fixed-rejected', 40, 370, 240, 60) != before:
        raise RuntimeError('Controlled value did not override the native edit')
    click(480, 398)
    key('Return')
    key('x')
    wait('Ureplace')
    key('End')
    key('y')
    wait('Uappend')
    key('Return')
    key('z')
    wait('Ucleared')


with tempfile.TemporaryDirectory(prefix='unikit-text-modes-') as temp:
    project = Path(temp)/'app'
    project.mkdir()
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(ROOT/'test/text-modes/index.js', project/'index.js')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"TextModes"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in sys.argv[1:] or ('dev', 'aot'):
        smoke(mode, str(project), 'Modes ready', exercise)
