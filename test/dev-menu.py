import ctypes as c
import subprocess as sp
import time
from access import run_access
from smoke import focus_window


def exercise(out, lib, conn, env, app):
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi, GLib
    xt = c.CDLL('libXtst.so.6')
    log = out/'host.log'

    def trace():
        return log.read_text(errors='replace')

    dev = 'Metro: http://' in trace()
    mode = 'active' if dev else 'production'
    window = c.c_ulong(focus_window(lib, conn))
    context = GLib.MainContext.default()
    desktop = Atspi.get_desktop(0)

    def resize(width, height):
        mark = len(trace())
        lib.XResizeWindow(conn, window, width, height)
        lib.XSync(conn, 0)
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline and app.poll() is None:
            if f'presented {width}x{height}' in trace()[mark:]:
                return
            time.sleep(.04)
        raise RuntimeError(f'Missing resized frame: {log}')

    def tree():
        seen = {}
        pending = [desktop]
        while pending:
            node = pending.pop()
            node.clear_cache()
            name = node.get_name()
            if name:
                seen.setdefault(name, []).append(node)
            pending.extend(filter(None, (node.get_child_at_index(i) for i in range(node.get_child_count()))))
        return seen

    def wait(label, expected, forbidden=(), focus=None):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline and app.poll() is None:
            while context.pending():
                context.iteration(False)
            try:
                nodes = tree()
                if set(expected) <= nodes.keys() and not set(forbidden) & nodes.keys():
                    if not focus or nodes[focus][0].get_state_set().contains(Atspi.StateType.FOCUSED):
                        sp.run(['import', '-window', 'root', out/f'dev-menu-{label}.png'], env=env, check=True, timeout=5)
                        return nodes
            except GLib.Error:
                pass
            time.sleep(.05)
        raise RuntimeError(f'Missing {label}: {log}')

    def key(*names):
        for down in (1, 0):
            for name in names if down else reversed(names):
                code = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(name.encode()))
                xt.XTestFakeKeyEvent(conn, code, down, 0)
                lib.XSync(conn, 0)
        time.sleep(.06)

    def click(x, y):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        for down in (1, 0):
            xt.XTestFakeButtonEvent(conn, 1, down, 0)
            lib.XSync(conn, 0)
            time.sleep(.04)

    def state(label, count):
        return wait(label, [f'A Developer {mode} count={count}', 'Open menu', 'Count'], ['Developer Menu', 'Confirm'])

    def menu(label):
        names = ['Developer Menu', 'F1  Increment', 'F2  Add ten', 'Reload', 'Cancel']
        nodes = wait(label, names, ['Open menu', 'Count'], names[1])
        if len(nodes[names[1]]) != 1 or nodes[names[1]][0].get_role() != Atspi.Role.PUSH_BUTTON:
            raise RuntimeError('Duplicate menu item or missing button role')
        return nodes

    state('ready', 0)
    click(70, 110)
    if not dev:
        key('Control_L', 'm')
        key('F1')
        click(70, 375)
        state('release', 5)
        print('AOT: DevMenu import, inert show and shortcuts OK')
        return
    menu('open')
    key('Return')
    state('first', 1)
    key('Control_L', 'm')
    choices = menu('keyboard')
    button = choices['F2  Add ten'][0]
    if not button.do_action(0):
        raise RuntimeError('Menu AT-SPI activation rejected')
    state('second', 11)
    key('F1')
    state('shortcut', 12)
    click(70, 200)
    menu('repeat')
    key('Escape')
    state('canceled', 12)
    click(70, 290)
    wait('alert', ['Confirm', 'OK'], ['Developer Menu'])
    key('Control_L', 'm')
    key('Return')
    state('restored', 12)
    click(70, 470)
    wait('many', ['Developer Menu', 'F1  Increment'], ['Open menu'], 'F1  Increment')
    key('F5')
    key('Escape')
    state('blocked-shortcut', 12)
    key('Control_L', 'm')
    wait('many-again', ['Developer Menu', 'F1  Increment'], ['Open menu'], 'F1  Increment')
    resize(260, 160)
    key('End')
    key('Up')
    key('Up')
    items = wait('last-shortcut', ['Developer Menu', 'F12  Add 12'], ['Overflow'], 'F12  Add 12')
    last = items['F12  Add 12'][0].get_extents(Atspi.CoordType.WINDOW)
    if not (0 <= last.x < last.x + last.width <= 260 and 0 <= last.y < last.y + last.height <= 160):
        raise RuntimeError('Selected shortcut clipped in compact menu')
    key('Return')
    resize(800, 600)
    state('last-result', 24)
    key('F12')
    state('twelfth', 36)
    resize(640, 440)
    click(70, 110)
    wait('before-scroll', ['Developer Menu', 'F1  Increment'], ['Open menu'], 'F1  Increment')
    key('End')
    key('Up')
    choices = wait('before-reload', ['Developer Menu', 'Reload', 'Cancel'], ['Open menu'], 'Reload')
    box = choices['Reload'][0].get_extents(Atspi.CoordType.WINDOW)
    click(box.x + box.width//2, box.y + box.height//2)
    state('reloaded', 0)
    if trace().count('RN host status=0') != 1 or trace().count('Metro HMR ready pid=') != 2:
        raise RuntimeError('Expected one new development host')
    window = c.c_ulong(focus_window(lib, conn))
    size = sp.check_output(['import', '-window', str(window.value), '-format', '%wx%h', 'info:'], env=env, text=True, timeout=5)
    if size != '640x440':
        raise RuntimeError(f'Menu reload lost window size: {size}')
    resize(800, 600)
    key('Control_L', 'm')
    menu('closing')
    def verify():
        for marker in ('Stopped epoch=1 pending=0 retainedEmitters=0', 'Detached callbacks=0 modules=0',
                       'JS queue closed abandoned=0', 'Native module binding released', 'RN host status=0'):
            if trace().count(marker) != 2:
                raise RuntimeError(f'Incomplete development host cleanup: {log}')
        print('DevMenu: custom actions, replacement, Ctrl+M, Escape, alert isolation, reload and active close OK')
    return None, verify


run_access(__file__, '../runtime/js', 'Development', 'Developer', exercise)
