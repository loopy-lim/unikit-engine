import ctypes as c
from functools import partial
import re
import subprocess as sp
import time
from access import run_access
from smoke import focus_window, restart_surface

TITLE = 'Message options'
MESSAGE = 'Choose what to do with this message.'
BASIC = ['Reply', 'Delete', 'Cancel', 'Forward', 'Archive', 'Move', 'Mute']
HOME = {'Basic', 'Rules', 'Queue', 'Timer', 'Long', 'Invalid', 'Limit', 'Share'}
QUEUED = ['Sheet one', 'Sheet two', 'Sheet three']
RULES = [(('Reset', 'Apply'), 'Reset', 'key'), (('Reset', 'Apply', 'Close'), 'Apply', 'pointer'),
    (('Reset', 'Apply', 'Close'), 'Close', 'atspi')]
NAVIGATION = [('Tab', 0, 'Archive'), ('Tab', 0, 'Move'), ('Tab', 0, 'Delete'), ('Tab', 1, 'Move'),
    ('Home', 0, 'Delete'), ('End', 0, 'Move'), ('Up', 0, 'Archive'), ('Down', 0, 'Move')]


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

    def click(point, button=1):
        xt.XTestFakeMotionEvent(conn, -1, *point, 0)
        for down in (1, 0):
            xt.XTestFakeButtonEvent(conn, button, down, 0)
        lib.XSync(conn, 0)

    def key(name, shift=False):
        names = ['Shift_L', name] if shift else [name]
        for down in (1, 0):
            for symbol in names if down else reversed(names):
                xt.XTestFakeKeyEvent(conn, lib.XKeysymToKeycode(conn, lib.XStringToKeysym(symbol.encode())), down, 0)
            lib.XSync(conn, 0)

    def edges(node):
        frame = node.get_extents(Atspi.CoordType.WINDOW)
        return frame.x, frame.y, frame.width, frame.height

    def center(node):
        x, y, w, h = edges(node)
        return x + w // 2, y + h // 2

    def inside(inner, outer):
        return (inner[0] >= outer[0] and inner[1] >= outer[1]
            and inner[0] + inner[2] <= outer[0] + outer[2] and inner[1] + inner[3] <= outer[1] + outer[3])

    def color(name, node, expected):
        x, y, _, h = edges(node)
        pixel = sp.check_output(['magick', out/f'sheet-{name}.png', '-crop', f'1x1+{x+12}+{y+h//2}',
                                 '-depth', '8', 'rgb:-'], timeout=5).hex()
        if pixel != expected:
            raise RuntimeError(f'Unexpected sheet color {pixel}, expected {expected}: {name}')

    def states(node):
        state = node.get_state_set()
        return state.contains(Atspi.StateType.ENABLED), state.contains(Atspi.StateType.FOCUSED)

    def container(node, role):
        while node is not None and node.get_role() != role:
            node = node.get_parent()
        if node is None:
            raise RuntimeError(f'Missing accessible {role} around a sheet button')
        return node

    def check(name, events, actions=None, selected=None, size='800x600'):
        seen, nodes = [], {}
        end = time.monotonic() + 4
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
                frames = re.findall(r'^presented (\d+x\d+) A Sheets events=(.+)$', log.read_text(errors='replace'), re.M)
                seen = [text for viewport, text in frames[-1:] if viewport == size]
                matches = actions(nodes) if callable(actions) else set(HOME if actions is None else actions) == nodes.keys()
                if seen and seen[-1] == events and matches and (not selected or states(nodes[selected])[1]):
                    sp.run(['import', '-window', 'root', '-crop', size + '+0+0', out/f'sheet-{name}.png'], env=env, check=True, timeout=5)
                    print(name, events, selected, flush=True)
                    return nodes
            except (GLib.Error, KeyError):
                pass
            time.sleep(.04)
        sp.run(['import', '-window', 'root', out/f'sheet-{name}-failure.png'], env=env, check=True, timeout=5)
        raise RuntimeError(f'Sheet step {name} missing or wrong; expected {events}, saw {seen[-1:]} and {list(nodes)} in {log}')

    def closed():
        trace = log.read_text(errors='replace')
        epochs = re.findall(r'^Stopped epoch=(\d+) pending=0 retainedEmitters=0$', trace, re.M)
        if epochs != (['1', '2', '3'] if standalone else ['1']) or 'shareMarker7' in trace:
            raise RuntimeError(f'Sheet shutdown or share content exposure: {log}')
        if standalone:
            print('Standalone AOT: queued sheets and alerts retired across three surfaces OK', flush=True)

    spots = {name: center(node) for name, node in check('initial', '-').items()}
    if standalone:
        for epoch in (1, 2):
            click(spots['Queue'])
            check(f'pending-{epoch}', 'Q', QUEUED, 'Sheet one')
            restart_surface(lib, conn, app, log, epoch+1)
            check(f'reset-{epoch}', '-')
        click(spots['Basic'])
        check('fresh', 'B', BASIC, 'Forward')
        key('Return')
        check('restart-answer', 'B:3')
        return window, closed
    state = ''
    click(spots['Basic'])
    state += 'B'
    sheet = check('basic', state, BASIC, 'Forward')
    color('basic', sheet['Forward'], '2455c6')
    color('basic', sheet['Reply'], 'eff3fa')
    pane = container(sheet['Forward'], Atspi.Role.DIALOG)
    box = edges(pane)
    if ((pane.get_name(), pane.get_description()) != (TITLE, MESSAGE) or not inside(box, (0, 0, 800, 600))
            or abs(2 * box[0] + box[2] - 800) > 1 or abs(2 * box[1] + box[3] - 600) > 1):
        raise RuntimeError(f'Sheet dialog unnamed or off center: {box} {pane.get_name()!r}')
    flags = {name: states(node) for name, node in sheet.items()}
    if ({name for name, flag in flags.items() if flag[0]} != set(BASIC) - {'Reply', 'Mute'}
            or {name for name, flag in flags.items() if flag[1]} != {'Forward'}):
        raise RuntimeError(f'Sheet enabled or focused states wrong: {flags}')
    click(center(sheet['Reply']))
    try:
        if sheet['Mute'].do_action(0):
            raise RuntimeError('Disabled sheet item accepted an action')
    except GLib.Error:
        pass
    time.sleep(.15)
    check('disabled', state, BASIC, 'Forward')
    click(spots['Queue'])
    time.sleep(.15)
    check('isolated', state, BASIC, 'Forward')
    for i, (symbol, shift, target) in enumerate(NAVIGATION):
        key(symbol, shift)
        sheet = check(f'nav-{i}', state, BASIC, target)
    color('nav-0', sheet['Archive'], 'b32838')
    click(center(sheet['Archive']))
    state += ':4'
    check('answered', state)
    try:
        sheet['Archive'].clear_cache()
        if sheet['Archive'].do_action(0):
            raise RuntimeError('Dismissed sheet action remained live')
    except GLib.Error:
        pass
    time.sleep(.15)
    click(spots['Basic'])
    state += 'B'
    check('reopen', state, BASIC, 'Forward')
    key('Return')
    state += ':3'
    check('return', state)
    click(spots['Basic'])
    state += 'B'
    check('reopen-cancel', state, BASIC, 'Forward')
    key('Escape')
    state += ':2'
    check('escape', state)
    print('Sheet: identities, DIALOG role, centered geometry, states, disabled and modal input rejection, navigation OK', flush=True)
    for i, (names, target, method) in enumerate(RULES):
        click(spots['Rules'])
        state += 'E'
        check(f'rule-{i}', state, list(names), 'Reset')
        key('Escape')
        time.sleep(.15)
        sheet = check(f'rule-escape-{i}', state, list(names), 'Reset')
        if i == 1:
            color('rule-escape-1', sheet['Close'], '313d50')
        if method == 'key':
            key('Return')
        elif method == 'pointer':
            click(center(sheet[target]))
        elif not sheet[target].do_action(0):
            raise RuntimeError('Sheet button activation rejected')
        state += f':{names.index(target)}'
        check(f'rule-done-{i}', state)
    print('Sheet: Escape answers only an enabled non-destructive cancel; key, pointer and AT-SPI answers carry original index OK', flush=True)
    click(spots['Queue'])
    state += 'Q'
    sheet = check('queue-sheet', state, QUEUED, 'Sheet one')
    box = edges(container(sheet['Sheet one'], Atspi.Role.DIALOG))
    spot = center(sheet['Sheet two'])
    click(spot)
    time.sleep(.14)
    click(spot)
    time.sleep(.36)
    state += ':1'
    alert = check('queue-alert', state, ['First', 'Second', 'Keep'], 'Keep')
    if edges(container(alert['Keep'], Atspi.Role.ALERT)) != box:
        raise RuntimeError('Sheet geometry differs from the alert geometry')
    key('Return')
    state += 'c'
    check('queue-last', state, ['Again', 'Stop'], 'Again')
    key('Escape')
    state += ':1'
    check('queue-done', state)
    print('Sheet: sheet-alert-sheet FIFO, stale double click and dismissed action rejected, alert geometry parity OK', flush=True)
    click(spots['Timer'])
    state += 'D'
    check('timer-open', state, ['Later', 'Never'], 'Never')
    check('timer-dismissed', state, ['Finish'], 'Finish')
    state += 'd'
    check('timer-alert', state, ['Finish'], 'Finish')
    key('Return')
    state += 'f'
    check('timer-next', state, ['Next sheet'], 'Next sheet')
    key('Return')
    state += ':0'
    check('timer-done', state)
    print('Sheet: repeated dismiss skips callback, preserves active alert and queued sheet OK', flush=True)
    options = [f'Option {i}' for i in range(1, 25)]

    def block(start=None):
        def accept(names):
            indices = sorted(options.index(name) for name in names) if names and set(names) <= set(options) else []
            return bool(indices) and indices == list(range(indices[0], indices[0] + len(indices))) and (start is None or indices[0] == start)
        return accept

    click(spots['Long'])
    state += 'L'
    sheet = check('long', state, block(0), 'Option 2')
    last = max(sheet, key=options.index)
    if inside(edges(sheet[last]), edges(container(sheet[last], Atspi.Role.DIALOG))):
        raise RuntimeError('Long sheet exposes no clipped option')
    try:
        sheet[last].do_action(0)
    except GLib.Error:
        pass
    sheet = check('long-reveal', state, block(), last)
    if not inside(edges(sheet[last]), edges(container(sheet[last], Atspi.Role.DIALOG))):
        raise RuntimeError('Clipped option was not revealed')
    key('End')
    sheet = check('long-end', state, block(), 'Option 24')
    row = edges(sheet['Option 24'])
    if not inside(row, edges(container(sheet['Option 24'], Atspi.Role.DIALOG))):
        raise RuntimeError('Last option was not revealed')
    lib.XResizeWindow(conn, c.c_ulong(window), 260, 190)
    lib.XSync(conn, 0)
    sheet = check('long-narrow', state, block(), 'Option 24', '260x190')
    narrow = edges(sheet['Option 24'])
    if narrow[3] != row[3] or not inside(narrow, (0, 0, 260, 190)):
        raise RuntimeError(f'Focused option clipped after resize: {narrow}')
    click((110, narrow[1] - 10))
    revealed = check('long-pointer', state, block(), 'Option 23', '260x190')
    if not inside(edges(revealed['Option 23']), edges(container(revealed['Option 23'], Atspi.Role.DIALOG))):
        raise RuntimeError('Partially visible destructive choice did not scroll into view')
    click((110, narrow[1] - 10))
    time.sleep(.12)
    check('long-double', state, block(), 'Option 23', '260x190')
    key('End')
    check('long-back', state, block(), 'Option 24', '260x190')
    lib.XResizeWindow(conn, c.c_ulong(window), 800, 600)
    lib.XSync(conn, 0)
    check('long-wide', state, block(), 'Option 24')
    key('Return')
    state += ':23'
    check('long-done', state)
    print('Sheet: clipped option revealed before answering, End reveal, narrow window reveal OK', flush=True)
    click(spots['Invalid'])
    state += 'xxxxxxI'
    check('invalid', state)
    click(spots['Basic'])
    state += 'B'
    check('after-invalid', state, BASIC, 'Forward')
    key('Escape')
    state += ':2'
    check('recovered', state)
    print('Sheet: invalid index and all-disabled options rejected without presenting, queue clean OK', flush=True)
    click(spots['Limit'])
    state += 'G'
    enabled = 'Action 31'
    check('limit', state, lambda names: enabled in names, enabled)
    for symbol in ('Escape', 'Up', 'Home'):
        key(symbol)
    time.sleep(.12)
    check('only-enabled', state, lambda names: enabled in names, enabled)
    key('Return')
    state += ':31'
    check('selected', state)
    click(spots['Share'])
    state += 'rr'
    check('share', state)
    print('Sheet: reentrant capacity, unpublished dismissal, original index 31 and share rejection OK', flush=True)
    for height, method in ((100, 'key'), (68, 'key'), (56, 'pointer'), (48, 'atspi'), (36, 'key')):
        click(spots['Basic'])
        state += 'B'
        check(f'before-{height}', state, BASIC, 'Forward')
        lib.XResizeWindow(conn, c.c_ulong(window), 260, height)
        lib.XSync(conn, 0)
        size = f'260x{height}'
        name = f'short-{height}'
        button = check(name, state, lambda names: 'Forward' in names, 'Forward', size)['Forward']
        row = edges(button)
        if not (24 <= row[3] <= 40 and inside(row, edges(button.get_parent())) and inside(row, (0, 0, 260, height))):
            raise RuntimeError(f'Clipped action in {size}: {row}')
        color(name, button, '2455c6')
        pane = container(button, Atspi.Role.DIALOG)
        assert (pane.get_name(), pane.get_description()) == (TITLE, MESSAGE)
        x, y, width, h = edges(button.get_parent())
        strip = sp.check_output(['magick', out/f'sheet-{name}.png', '-crop', f'1x{h}+{x+width-6}+{y}',
                                 '-depth', '8', 'rgb:-'], timeout=5)
        assert strip.count(bytes.fromhex('78869b')) >= 5, f'Missing action scroll indicator in {size}'
        if height in (48, 56):
            header = sp.check_output(['magick', out/f'sheet-{name}.png', '-crop', f'1x{y}+{x+width-6}+0',
                                      '-depth', '8', 'rgb:-'], timeout=5)
            assert bytes.fromhex('78869b') in header, f'Missing header scroll indicator in {size}'
        target = 'Forward'
        if height == 100:
            click(center(button), 5)
            sheet = check('short-wheel', state, lambda nodes: inside(edges(nodes['Move']), (x, y, width, h)), size=size)
            color('short-wheel', sheet['Move'], 'eff3fa')
            key('Home')
            target = 'Delete'
        elif height == 36:
            key('End')
            target = 'Move'
        if target != 'Forward':
            button = check(f'{name}-edge', state, lambda names: target in names, target, size)[target]
            assert inside(edges(button), (x, y, width, h))
            color(f'{name}-edge', button, 'b32838' if target == 'Delete' else '2455c6')
        if method == 'key':
            key('Return')
        elif method == 'pointer':
            click(center(button))
        elif not button.do_action(0):
            raise RuntimeError('Compact action rejected')
        state += f':{BASIC.index(target)}'
        check(f'answered-{height}', state, lambda names: target not in names, size=size)
        lib.XResizeWindow(conn, c.c_ulong(window), 800, 600)
        lib.XSync(conn, 0)
        check(f'restored-{height}', state)
    print('Sheet: short windows preserve visible keyboard, mouse and AT-SPI activation OK', flush=True)
    click(spots['Queue'])
    check('shutdown', state+'Q', QUEUED, 'Sheet one')
    return window, closed


if __name__ == '__main__':
    run_access(__file__, '../runtime/js', 'Sheets', 'Sheets', exercise, restart=partial(exercise, standalone=True))
