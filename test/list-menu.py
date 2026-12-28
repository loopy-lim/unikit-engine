import ctypes as c
import re
import subprocess as sp
import time
from access import run_access
from smoke import focus_window


def exercise(out, lib, conn, env, app):
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi, GLib
    desktop = Atspi.get_desktop(0)
    context = GLib.MainContext.default()
    xt = c.CDLL('libXtst.so.6')
    xt.XTestFakeMotionEvent(conn, -1, 220, 120, 0)
    focus_window(lib, conn)

    def key(name, ctrl=False):
        keys = ['Control_L', name] if ctrl else [name]
        for down in (1, 0):
            for sym in keys if down else reversed(keys):
                code = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(sym.encode()))
                xt.XTestFakeKeyEvent(conn, code, down, 0)
        lib.XSync(conn, 0)

    def click(x, y=65, button=1):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        for down in (1, 0):
            xt.XTestFakeButtonEvent(conn, button, down, 0)
        lib.XSync(conn, 0)

    def check(name, state, label, focus=0, size=0, *, visible=False):
        state += f' focus={focus} size={size}'
        end = time.monotonic() + 5
        seen = ''
        while app.poll() is None and time.monotonic() < end:
            frames = re.findall('^presented 800x600 A Menu (.*)$', (out/'host.log').read_text(errors='replace'), re.M)
            if frames:
                seen = frames[-1]
            while context.pending():
                context.iteration(False)
            if re.fullmatch(state, seen):
                try:
                    todo = [desktop]
                    while todo:
                        node = todo.pop()
                        node.clear_cache()
                        if node.get_name() == label:
                            image = out/f'{name}.png'
                            sp.run(['import', '-window', 'root', image], env=env, check=True, timeout=5)
                            if visible:
                                column = sp.check_output(['magick', image, '-crop', '1x480+300+100',
                                                          '-depth', '8', 'rgb:-'], timeout=5)
                                if bytes.fromhex('f2f2fd') * 48 not in column:
                                    break
                            return node
                        todo.extend(filter(None, (node.get_child_at_index(i) for i in range(node.get_child_count()))))
                except GLib.Error:
                    pass
            time.sleep(.04)
        raise RuntimeError(f'{name}: expected {label} (visible={visible}), last state {seen}: {out}')

    def open_menu(name, state, size=0):
        click(220, 120, 3)
        item = check(name, state, 'Inspect', size=size)
        if item.get_role() != Atspi.Role.MENU_ITEM or not item.get_n_actions():
            raise RuntimeError(f'Not an accessible menu action: {out}')
        return item

    start = 'cancel=- hit=- reuse=- y=0'
    check('owner', f'phase=0 {start}', 'Row 0 rev 0')
    click(80)
    open_menu('before-refresh', f'phase=arm1 {start}')
    check('after-refresh', f'phase=1 {start}', 'Inspect')
    key('Escape')
    kept = 'cancel=0 hit=- reuse=- y=0'
    check('same-dismiss', f'phase=1 {kept}', 'Row 0 rev 1')
    click(260)
    stale = open_menu('before-jump', f'phase=arm2 {kept}')
    count = stale.get_n_actions()
    moved = r'phase=2 cancel=0 hit=- reuse=[1-9]\d* y=240000'
    check('recycled', moved, 'Row 5000 rev 2')
    for action in [stale.grab_focus, *(lambda i=i: stale.do_action(i) for i in range(count))]:
        try:
            stale.clear_cache()
            if action():
                raise RuntimeError(f'Recycled popup still actionable: {out}')
        except GLib.Error:
            pass
    key('Escape')
    time.sleep(.2)
    check('rejected', moved, 'Row 5000 rev 2')
    open_menu('fresh-open', moved)
    key('End')
    key('Return')
    final = r'cancel=0 hit=5000/1 reuse=[1-9]\d* y=240000'
    check('fresh-press', f'phase=2 {final}', 'Row 5000 rev 2')
    print('Open menu: refresh and cancel, FlashList reuse, retired action rejection and fresh press OK', flush=True)

    click(445)
    check('form', f'phase=3 {final}', 'Row 42 rev 3')
    click(625)
    open_menu('before-shift', f'phase=arm4 {final}')
    check('after-shift', f'phase=4 {final}', 'Inspect')
    key('Escape')
    dismissed = r'cancel=0,42 hit=5000/1 reuse=[1-9]\d* y=240000'
    editor = check('form-dismiss', f'phase=4 {dismissed}', 'Field')
    if not editor.grab_focus():
        raise RuntimeError('Cannot focus editor')
    check('field-focus', f'phase=4 {dismissed}', 'Field', 1)
    key('x')
    check('field-typed', f'phase=4 {dismissed}', 'Field', 1, 1)
    key('Return')
    check('field-shifted', f'phase=5 {dismissed}', 'Field', 1, 1)
    key('z', ctrl=True)
    check('field-undo', f'phase=5 {dismissed}', 'Field', 1, 0, visible=True)
    if not editor.grab_focus():
        raise RuntimeError('Reflow retired a stable accessible')
    key('y')
    check('field-current', f'phase=5 {dismissed}', 'Field', 1, 1, visible=True)
    key('Return')
    check('field-below', f'phase=6 {dismissed}', 'Field', 1, 1)
    key('Left')
    check('field-move', f'phase=6 {dismissed}', 'Field', 1, 1, visible=True)
    key('Return')
    check('field-above', f'phase=7 {dismissed}', 'Field', 1, 1)
    key('x')
    check('field-revealed', f'phase=7 {dismissed}', 'Field', 1, 2, visible=True)
    print('Shifted form: menu cancellation, focus, undo, caret motion and typing visible OK', flush=True)
    click(250, 260, 4)
    time.sleep(.4)
    click(625)
    open_menu('shift-action', f'phase=arm4 {dismissed}', size=2)
    check('shifted-action', f'phase=4 {dismissed}', 'Inspect', size=2)
    key('Home')
    key('Return')
    check('shift-press', r'phase=4 cancel=0,42 hit=5000/1,42/0 reuse=[1-9]\d* y=240000', 'Field', size=2)
    print('Shifted form: same menu action delivered once after reflow OK', flush=True)


if __name__ == '__main__':
    run_access(__file__, 'lists', 'Menus', 'Menu', exercise)
