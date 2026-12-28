import ctypes as c
import re
import subprocess as sp
import time
from access import run_access


def exercise(out, lib, conn, env, app):
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi, GLib
    desktop = Atspi.get_desktop(0)
    context = GLib.MainContext.default()
    xt = c.CDLL('libXtst.so.6')
    log = out/'host.log'
    xt.XTestFakeMotionEvent(conn, -1, 270, 170, 0)
    lib.XDefaultRootWindow.restype = c.c_ulong
    window, child = c.c_ulong(lib.XDefaultRootWindow(conn)), c.c_ulong()
    coords = [c.c_int() for _ in range(5)]
    if not lib.XQueryPointer(conn, window, c.byref(window), c.byref(child), *(c.byref(i) for i in coords)) or not child.value:
        raise RuntimeError('No list window')
    lib.XSetInputFocus(conn, child, 2, 0)
    lib.XSync(conn, 0)

    def key(name):
        code = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(name.encode()))
        for pressed in (1, 0):
            xt.XTestFakeKeyEvent(conn, code, pressed, 0)
        lib.XSync(conn, 0)

    def find(label):
        deadline = time.monotonic()+6
        while time.monotonic() < deadline and app.poll() is None:
            while context.pending():
                context.iteration(False)
            try:
                stack = [desktop]
                while stack:
                    node = stack.pop()
                    node.clear_cache()
                    if node.get_name() == label:
                        return node
                    stack.extend(filter(None, (node.get_child_at_index(i) for i in range(node.get_child_count()))))
            except GLib.Error:
                pass
            time.sleep(.05)
        raise RuntimeError(f'Missing {label}: {out}')

    def check(name, state):
        deadline = time.monotonic()+5
        while app.poll() is None and time.monotonic() < deadline:
            frames = re.findall('^presented 800x600 A Recycle (.*)$', log.read_text(errors='replace'), re.M)
            if frames and re.fullmatch(state, frames[-1]):
                sp.run(['import', '-window', 'root', out/f'{name}.png'], env=env, check=True, timeout=5)
                return frames[-1]
            time.sleep(.04)
        raise RuntimeError(f'Unexpected list focus at {name}: {out}')

    def retired(node, count):
        for action in [node.grab_focus, *(lambda i=i: node.do_action(i) for i in range(count))]:
            try:
                node.clear_cache()
                if action():
                    raise RuntimeError(f'Retired accessible still accepts actions: {out}')
            except GLib.Error:
                pass

    old = find('Pick row 0')
    actions = old.get_n_actions()
    if not actions:
        raise RuntimeError(f'No original button actions: {out}')
    key('Tab')
    check('focused', 'focus=0 count=0 hit=- reused=- y=0 typed=-')
    key('Return')
    find('Pick row 5000')
    jumped = check('jumped', r'focus=- count=1 hit=0 reused=[1-9]\d* y=240000 typed=-')
    key('Return')
    key('space')
    retired(old, actions)
    time.sleep(.35)
    check('retired', jumped)
    if not find('Pick row 5000').grab_focus():
        raise RuntimeError(f'Cannot focus current row: {out}')
    check('current', 'focus=5000 count=1 hit=0 reused=- y=240000 typed=-')
    key('Return')
    check('activated', 'focus=5000 count=2 hit=5000 reused=- y=240000 typed=-')
    print('FlashList keyboard and AT-SPI: recycled action retired, fresh focus and activation OK', flush=True)

    editor = find('Edit row 5000')
    if not editor.grab_focus():
        raise RuntimeError(f'Cannot focus editor: {out}')
    check('editor-active', 'focus=edit5000 count=2 hit=5000 reused=- y=240000 typed=-')
    key('x')
    check('editor-original', 'focus=edit5000 count=2 hit=5000 reused=- y=240000 typed=5000')
    key('Return')
    find('Edit row 8000')
    key('x')
    time.sleep(.3)
    check('editor-retired', r'focus=- count=2 hit=5000 reused=\d+ y=384000 typed=5000')
    retired(editor, 0)
    if not find('Edit row 8000').grab_focus():
        raise RuntimeError(f'Cannot focus fresh editor: {out}')
    check('editor-fresh', 'focus=edit8000 count=2 hit=5000 reused=- y=384000 typed=5000')
    key('x')
    check('editor-typed', 'focus=edit8000 count=2 hit=5000 reused=- y=384000 typed=8000')
    if not find('Pick row 8000').grab_focus():
        raise RuntimeError(f'Cannot focus modal trigger: {out}')
    check('modal-origin', 'focus=8000 count=2 hit=5000 reused=- y=384000 typed=8000')
    key('Return')
    find('Move list')
    key('Return')
    moved = check('modal-recycled', r'focus=- count=3 hit=8000 reused=\d+ y=96000 typed=8000')
    key('Escape')
    find('Pick row 2000')
    key('Return')
    time.sleep(.3)
    check('modal-retired', moved)
    print('Recycled TextInput: stale keys and focus rejected, fresh typing and modal retirement OK', flush=True)


if __name__ == '__main__':
    run_access(__file__, 'lists', 'Focus', 'Recycle', exercise)
