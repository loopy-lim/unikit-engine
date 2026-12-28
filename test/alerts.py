import ctypes as c
from functools import partial
import re
import subprocess as sp
import time
from access import run_access
from smoke import focus_window, restart_surface


def exercise(out, lib, conn, env, app, *, standalone=False):
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi, GLib
    context = GLib.MainContext.default()
    desktop = Atspi.get_desktop(0)
    xt = c.CDLL('libXtst.so.6')
    xt.XTestFakeMotionEvent(conn, -1, 85, 110, 0)
    window = focus_window(lib, conn)
    log = out/'host.log'

    def click(x, y):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        for down in (1, 0):
            xt.XTestFakeButtonEvent(conn, 1, down, 0)
        lib.XSync(conn, 0)

    def pixel(name, x, y, color):
        image = out/f'alert-{name}.png'
        value = sp.check_output(['magick', image, '-crop', f'1x1+{x}+{y}', '-depth', '8', 'rgb:-'], timeout=5).hex()
        if value != color:
            raise RuntimeError(f'Alert pixel at {x},{y} expected {color} saw {value}: {image}')

    def header(name, selected):
        top = selected.get_parent().get_extents(Atspi.CoordType.WINDOW).y
        label = sp.check_output(['magick', out/f'alert-{name}.png', '-crop', f'180x{top - 16}+40+16',
                                 '+repage', '-trim', '+repage', '-bordercolor', 'white', '-border', '10',
                                 '-resize', '300%', '-strip', 'png:-'], timeout=5)
        text = sp.check_output(['tesseract', 'stdin', 'stdout', '--psm', '6'], input=label, stderr=sp.DEVNULL, timeout=5)
        if b' '.join(text.split()) != b'Discard changes? Your unsaved edits will be lost.':
            raise RuntimeError(f'Incomplete warning in {name}: {text!r}')
        return label

    def key(name, count=1):
        code = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(name.encode()))
        for down in (1, 0) * count:
            xt.XTestFakeKeyEvent(conn, code, down, 0)
        lib.XSync(conn, 0)

    def check(name, events, actions=(), selected=None, size='800x600'):
        end = time.monotonic() + 4
        seen = []
        nodes = {}
        while app.poll() is None and time.monotonic() < end:
            while context.pending():
                context.iteration(False)
            try:
                stack = [desktop]
                nodes = {}
                while stack:
                    node = stack.pop()
                    node.clear_cache()
                    if node.get_role() == Atspi.Role.PUSH_BUTTON:
                        nodes[node.get_name()] = node
                    stack.extend(filter(None, (node.get_child_at_index(i) for i in range(node.get_child_count()))))
                frames = re.findall(r'^presented (\d+x\d+) A Alerts events=(.+)$', log.read_text(errors='replace'), re.M)
                seen = [events for viewport, events in frames[-1:] if viewport == size]
                if not seen or seen[-1] != events:
                    time.sleep(.03)
                    continue
                expected = set(actions) if actions else {'Confirm', 'Default', 'Queue', 'Background', 'Choices', 'Limits'}
                if expected == nodes.keys():
                    if not selected or nodes[selected].get_state_set().contains(Atspi.StateType.FOCUSED):
                        sp.run(['import', '-window', 'root', '-crop', size + '+0+0', out/f'alert-{name}.png'], env=env, check=True, timeout=5)
                        print(name, events, selected, flush=True)
                        return nodes
            except GLib.Error:
                pass
            time.sleep(.04)
        sp.run(['import', '-window', 'root', out/f'{name}-failure.png'], env=env, check=True, timeout=5)
        raise RuntimeError(f'Alert step {name} missing or wrong; expected {events}, saw {seen[-1:]} and {list(nodes)} in {log}')

    buttons = ['Discard', 'Cancel', 'Keep editing']
    home = check('initial', '-')
    if standalone:
        for epoch in (1, 2):
            click(85, 478)
            check(f'pending-{epoch}', 'V', ['Close 1'], 'Close 1')
            restart_surface(lib, conn, app, log, epoch + 1)
            check(f'reset-{epoch}', '-')
        click(85, 110)
        check('fresh', 'Q', buttons, 'Keep editing')
        key('Return')
        check('answered', 'QK')

        def closed():
            trace = log.read_text(errors='replace')
            if re.findall(r'^Stopped epoch=(\d+) pending=0 retainedEmitters=0$', trace, re.M) != ['1', '2', '3']:
                raise RuntimeError(f'Alert surface teardown failed: {log}')
            print('Standalone AOT: queued alerts retired across three surfaces OK', flush=True)
        return window, closed
    if not home['Confirm'].grab_focus() or not home['Confirm'].do_action(0):
        raise RuntimeError('Failed to open dialog')
    opened = check('confirm', 'Q', buttons, 'Keep editing')
    pixel('confirm', 210, 380, '2455c6')
    old = opened['Discard']
    dialog = old.get_parent()
    if dialog.get_role() != Atspi.Role.ALERT or dialog.get_name() != 'Discard changes?' or dialog.get_description() != 'Your unsaved edits will be lost.':
        raise RuntimeError('Missing accessible alert title or message')
    click(85, 330)
    time.sleep(.1)
    check('protected', 'Q', buttons, 'Keep editing')
    key('Escape')
    check('cancel', 'QC', selected='Confirm')
    click(85, 110)
    check('repeat', 'QCQ', buttons, 'Keep editing')
    try:
        old.clear_cache()
        if old.do_action(0):
            raise RuntimeError('Old alert action remained live')
    except GLib.Error:
        pass
    key('Return')
    check('preferred', 'QCQK')
    click(85, 110)
    check('again', 'QCQKQ', buttons, 'Keep editing')
    key('Tab')
    fresh = check('tab', 'QCQKQ', buttons, 'Discard')
    pixel('tab', 210, 292, 'b32838')
    frame = fresh['Discard'].get_extents(Atspi.CoordType.WINDOW)
    click(frame.x + frame.width//2, frame.y + frame.height//2)
    check('pointer', 'QCQKQD')
    click(85, 185)
    first = check('first', 'QCQKQDP', ['Continue'], 'Continue')
    if not first['Continue'].do_action(0):
        raise RuntimeError('Failed to acknowledge notice')
    check('second', 'QCQKQDP1', ['Next'], 'Next')
    key('Return')
    check('follow', 'QCQKQDP12', ['Finish'], 'Finish')
    key('Return')
    check('done', 'QCQKQDP123')
    click(85, 255)
    check('default', 'QCQKQDP123N', ['OK'], 'OK')
    pixel('default', 206, 256, '202937')
    key('Escape')
    check('closed', 'QCQKQDP123N')
    click(85, 330)
    check('background', 'QCQKQDP123N!')
    click(85, 400)
    choices = [f'Item {i}' for i in range(1, 33)]
    state = 'QCQKQDP123N!L'
    top = check('choices', state, choices[:12], 'Item 1')
    pixel('choices', 604, 140, 'abb9cf')
    pixel('choices', 220, 105, 'd8e5ff')
    if not top['Item 12'].scroll_to(Atspi.ScrollType.ANYWHERE):
        raise RuntimeError('Adjacent choice failed to scroll into view')
    scrolled = check('scroll', state, choices[:14], 'Item 1')
    frame = scrolled['Item 12'].get_extents(Atspi.CoordType.WINDOW)
    if (frame.y, frame.height) != (536, 40):
        raise RuntimeError(f'Choice 12 not revealed: {frame.y}, {frame.height}')
    if not scrolled['Item 1'].do_action(0):
        raise RuntimeError('Offscreen choice could not be revealed')
    check('reveal', state, choices[:12], 'Item 1')
    key('Escape')
    key('End')
    last = check('end', state, choices[20:], 'Item 32')
    pixel('end', 210, 556, '2455c6')
    frame = last['Item 32'].get_extents(Atspi.CoordType.WINDOW)
    if (frame.y, frame.height) != (536, 40):
        raise RuntimeError(f'Choice 32 not revealed: {frame.y}, {frame.height}')
    key('Return')
    state += ':32'
    check('last', state)
    click(85, 542)
    key('x')
    key('Return')
    state += 'XQ'
    check('draft', state, buttons, 'Keep editing')
    key('z')
    key('Escape')
    key('y')
    state += 'CY'
    check('restore', state)
    click(85, 478)
    state += 'V'
    for i in range(1, 9):
        check(f'queue-{i}', state, [f'Close {i}'], f'Close {i}')
        if i == 3:
            click(400, 330)
            time.sleep(.14)
            click(400, 330)
            time.sleep(.36)
            check('double', state + '3', ['Close 4'], 'Close 4')
        elif i == 4:
            click(400, 330)
        else:
            key('Return', 2 if i == 1 else 1)
        state += str(i)
    check('drained', state)
    print('Alert: 32 choices, editor isolation, validation and queue recovery OK', flush=True)
    click(85, 110)
    state += 'Q'
    check('before-resize', state, buttons, 'Keep editing')
    lib.XResizeWindow(conn, c.c_ulong(window), 260, 190)
    lib.XSync(conn, 0)
    small = check('narrow', state, buttons, 'Keep editing', '260x190')
    frame = small['Keep editing'].get_extents(Atspi.CoordType.WINDOW)
    if (frame.y, frame.height) != (126, 40):
        raise RuntimeError(f'Preferred action clipped after resize: {frame.y}, {frame.height}')
    pixel('narrow', 38, 142, '2455c6')
    narrow_header = header('narrow', small['Keep editing'])
    key('space')
    state += 'K'
    check('narrow-answered', state, size='260x190')
    lib.XResizeWindow(conn, c.c_ulong(window), 800, 600)
    lib.XSync(conn, 0)
    check('expanded', state)
    click(85, 110)
    state += 'Q'
    check('before-compact', state, buttons, 'Keep editing')
    for height, name in ((151, 'tight'), (160, 'compact')):
        lib.XResizeWindow(conn, c.c_ulong(window), 260, height)
        lib.XSync(conn, 0)
        compact = check(name, state, buttons[1:], 'Keep editing', f'260x{height}')
        if header(name, compact['Keep editing']) != narrow_header:
            raise RuntimeError(f'Alert text changed at height {height}')
    key('Up')
    check('compact-cancel', state, buttons, 'Cancel', '260x160')
    pixel('compact-cancel', 38, 102, '2455c6')
    click(130, 142)
    check('compact-revealed', state, buttons[1:], 'Keep editing', '260x160')
    key('Up')
    check('compact-return', state, buttons, 'Cancel', '260x160')
    key('Return')
    state += 'C'
    check('compact-answered', state, size='260x160')
    lib.XResizeWindow(conn, c.c_ulong(window), 800, 600)
    lib.XSync(conn, 0)
    check('full', state)
    print('Alert: double-click isolation and visible preferred action after resize OK', flush=True)
    click(85, 185)
    check('shutdown', state + 'P', ['Continue'], 'Continue')
    print('Alert: default, cancel, preferred, isolation, pointer, AT-SPI, queue and active shutdown OK', flush=True)


if __name__ == '__main__':
    run_access(__file__, '../runtime/js', 'Alerts', 'Alerts', exercise, restart=partial(exercise, standalone=True))
