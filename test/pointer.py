import ctypes as c
import shutil
import subprocess as sp
import sys
import tempfile
import time
from pathlib import Path
from smoke import ROOT, smoke


class Cursor(c.Structure):
    _fields_ = [(key, c.c_ushort) for key in ('x', 'y', 'width', 'height', 'xhot', 'yhot')] + [
        ('serial', c.c_ulong), ('pixels', c.POINTER(c.c_ulong)), ('atom', c.c_ulong), ('name', c.c_char_p)]


def exercise(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')
    fixes = c.CDLL('libXfixes.so.3')
    fixes.XFixesGetCursorImage.restype = c.POINTER(Cursor)
    log = out/'host.log'

    def icon():
        ptr = fixes.XFixesGetCursorImage(conn)
        try:
            image = ptr.contents
            return image.name
        finally:
            lib.XFree(ptr)

    def move(x, y):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        lib.XSync(conn, 0)
        time.sleep(.12)

    def button(number, down):
        xt.XTestFakeButtonEvent(conn, number, down, 0)
        lib.XSync(conn, 0)

    def click(number):
        button(number, 1)
        button(number, 0)

    def wait(*labels, cursor=None):
        deadline = time.monotonic()+4
        while app.poll() is None and time.monotonic() < deadline:
            frames = [s for s in log.read_text(errors='replace').splitlines() if s.startswith('presented ')]
            if frames and all(label in frames[-1] for label in labels) and (cursor is None or cursor == icon()):
                print(frames[-1], flush=True)
                return
            time.sleep(.04)
        raise RuntimeError(f'Missing {labels} or cursor mismatch: {log}')

    move(700, 450)
    lib.XDefaultRootWindow.restype = c.c_ulong
    root, child = c.c_ulong(lib.XDefaultRootWindow(conn)), c.c_ulong()
    coords = [c.c_int() for _ in range(5)]
    if not lib.XQueryPointer(conn, root, c.byref(root), c.byref(child), *(c.byref(i) for i in coords)) or not child.value:
        raise RuntimeError('Missing app window')

    def focus(window):
        lib.XSetInputFocus(conn, window, 2, 0)
        lib.XSync(conn, 0)

    def resize(width, height):
        lib.XResizeWindow(conn, child, width, height)
        lib.XSync(conn, 0)

    focus(child)
    arrow, hand, text = b'default', b'pointer', b'text'
    move(30, 100)
    wait('Pointer I - hand=1', 'p=0/0/0', cursor=hand)
    move(120, 160)
    wait('Pointer I - hand=1', cursor=hand)
    click(1)
    wait('Pointer IP - hand=0', 'p=1/1/1', 'e=mouse:1:0/0', cursor=arrow)
    move(100, 210)
    wait('Pointer IPO - hand=0', cursor=text)
    move(60, 275)
    wait('Pointer IPOE mouse:60,25', cursor=hand)
    click(5)
    wait('Pointer IPOEL mouse:60,', cursor=arrow)
    time.sleep(.2)
    click(4)
    wait('Pointer IPOELE mouse:60,25', cursor=hand)
    move(850, 275)
    wait('Pointer IPOELEL mouse:60,25')
    move(60, 275)
    wait('Pointer IPOELELE mouse:60,25', cursor=hand)
    move(50, 390)
    wait('Pointer IPOELELELAB ', cursor=arrow)
    shift = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(b'Shift_L'))
    xt.XTestFakeKeyEvent(conn, shift, 1, 0)
    lib.XSync(conn, 0)
    time.sleep(.05)
    move(70, 275)
    wait('mouse:70,25 hand=0 keys=0/1/0', cursor=hand)
    button(1, 1)
    wait('d=1/0/0', 'e=mouse:1:0/1', cursor=hand)
    move(80, 285)
    wait('mouse:80,35 hand=0 keys=0/1/1', cursor=hand)
    button(1, 0)
    xt.XTestFakeKeyEvent(conn, shift, 0, 0)
    move(90, 295)
    wait('mouse:90,45 hand=0 keys=0/0/0', 'd=1/1/0', 'e=mouse:1:0/0', cursor=hand)
    move(120, 160)
    wait('p=1/1/1', cursor=arrow)
    click(1)
    wait('p=2/2/2', 'e=mouse:1:0/0', cursor=hand)
    click(1)
    wait('p=3/3/3', 'e=mouse:1:0/0', cursor=arrow)
    move(100, 210)
    wait(cursor=text)
    click(1)
    wait('i=1/1/1', cursor=text)
    move(400, 130)
    button(1, 1)
    wait('c=1/0/0/1/0', 'e=mouse:1:0/1', 'rev=7')
    move(400, 230)
    wait('c=1/0/0/1/0', 'f=0/0/0/0')
    button(1, 0)
    wait('c=1/1/0/1/1', 'u=100,150', 'f=0/0/0/1', 'e=mouse:1:0/0')
    button(1, 1)
    wait('f=1/0/0/1', 'e=mouse:1:0/1')
    move(400, 130)
    button(1, 0)
    wait('c=1/2/0/1/1', 'u=100,50', 'f=1/0/0/1', 'e=mouse:1:0/0')
    button(1, 1)
    wait('c=2/2/0/2/1', 'e=mouse:1:0/1')
    focus(root)
    wait('c=2/2/1/2/2', 'e=mouse:1:0/0')
    focus(child)
    button(1, 0)
    move(410, 140)
    move(410, 240)
    wait('f=1/0/0/2')
    button(1, 1)
    wait('f=2/0/0/2', 'e=mouse:1:0/1')
    move(700, 450)
    wait(cursor=arrow)
    xt.XTestFakeKeyEvent(conn, shift, 1, 0)
    lib.XSync(conn, 0)
    button(1, 0)
    wait('f=2/1/0/3', 'e=mouse:1:0/0 shift=1')
    move(400, 130)
    button(1, 1)
    wait('c=3/2/1/3/2', 'e=mouse:1:0/1')
    resize(780, 600)
    wait('presented 780x600', 'c=3/2/2/3/3', 'e=mouse:1:0/0 shift=1')
    xt.XTestFakeKeyEvent(conn, shift, 0, 0)
    button(1, 0)
    resize(800, 600)
    wait('presented 800x600', 'c=3/2/2/3/3')
    move(400, 230)
    wait('f=2/1/0/4')
    button(1, 1)
    wait('f=3/1/0/4', 'e=mouse:1:0/1')
    move(850, 240)
    wait('f=3/1/1/', 'e=mouse:1:0/0')
    button(1, 0)
    move(400, 350)
    button(1, 1)
    move(405, 355)
    wait('KDGCR ', 'detached=1')
    move(400, 230)
    button(1, 0)
    click(1)
    wait('KDGCR ', 'f=4/2/1/')
    move(120, 160)
    wait('p=3/3/3', cursor=arrow)
    lib.XCreateSimpleWindow.restype = c.c_ulong
    overlay = c.c_ulong(lib.XCreateSimpleWindow(conn, root, 0, 0, 600, 400, 0, 0, 0))
    lib.XMapRaised(conn, overlay)
    focus(overlay)
    move(100, 210)
    lib.XDestroyWindow(conn, overlay)
    focus(child)
    wait('i=1/1/1', cursor=text)
    move(120, 160)
    click(1)
    wait('p=4/4/4', 'i=1/1/1', cursor=hand)
    print('X11 re-entry: repeated coordinates activate the original target OK', flush=True)


with tempfile.TemporaryDirectory(prefix='unikit-pointer-') as temp:
    project = Path(temp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(ROOT/'test/pointer/index.js', project/'index.js')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"Pointer"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in sys.argv[1:] or ('dev', 'aot'):
        smoke(mode, str(project), 'Pointer', exercise, screen='960x600x24')
