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
    xt.XTestFakeMotionEvent(conn, -1, 110, 120, 0)
    window = focus_window(lib, conn)
    log = out/'host.log'
    result, hits, cancel, phase, modal = '-', 0, 0, 'ready', 0
    width, height = 800, 600

    def press(*keys):
        for key in keys:
            code = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(key.encode()))
            assert code
            for down in (1, 0):
                xt.XTestFakeKeyEvent(conn, code, down, 0)
        lib.XSync(conn, 0)

    def click(x=110, y=120, button=1):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        for down in (1, 0):
            xt.XTestFakeButtonEvent(conn, button, down, 0)
        lib.XSync(conn, 0)

    def bounds(item):
        return item.get_extents(Atspi.CoordType.WINDOW)

    def choose(item):
        r = bounds(item)
        assert r.width > 0 and r.height == 30 and 0 <= r.x <= width-r.width and 0 <= r.y <= height-r.height
        click(r.x + r.width//2, r.y + r.height//2)

    def indicator(label, item, at_end):
        area = bounds(item.get_parent())
        strip = sp.check_output(['magick', out/f'path-{label}.png', '-crop',
            f'1x{area.height}+{area.x+area.width+2}+{area.y}', '-depth', '8', 'rgb:-'], timeout=4)
        first, last = strip[15:18], strip[-18:-15]
        thumb = bytes.fromhex('78869b')
        assert (first == thumb, last == thumb) == (not at_end, at_end), label

    def retired(node):
        for fn in (node.grab_focus, lambda: node.do_action(0)):
            try:
                node.clear_cache()
                assert not fn(), 'Retired menu item still actionable'
            except GLib.Error:
                pass

    def check(label, wanted=None, focused=None, *, first=None):
        expected = f'{result} hits={hits} cancel={cancel} {phase} modal={modal} bg=0'
        deadline = time.monotonic() + 4
        items, frames = {}, []
        while app.poll() is None and time.monotonic() < deadline:
            while context.pending():
                context.iteration(False)
            stack, items = [desktop], {}
            try:
                while stack:
                    obj = stack.pop()
                    obj.clear_cache()
                    if obj.get_role() == Atspi.Role.MENU_ITEM:
                        items[obj.get_name()] = obj
                    stack.extend(filter(None, (obj.get_child_at_index(i) for i in range(obj.get_child_count()))))
                frames = re.findall(r'^presented (\d+x\d+) A MenuPath (.+)$', log.read_text(errors='replace'), re.M)
                current = {name for name, item in items.items() if item.get_state_set().contains(Atspi.StateType.FOCUSED)}
                if first and (first not in items or 'Back: Documents' not in items or bounds(items[first]).y != bounds(items['Back: Documents']).y + 30):
                    time.sleep(.04)
                    continue
                size = f'{width}x{height}'
                if frames and frames[-1] == (size, expected) and (wanted in items if wanted else not items) and (not focused or current == {focused}):
                    sp.run(['import', '-window', 'root', '-crop', size+'+0+0', out/f'path-{label}.png'], env=env, check=True, timeout=4)
                    if focused:
                        item = items[focused]
                        assert item.get_state_set().contains(Atspi.StateType.SELECTED)
                        r = bounds(item)
                        assert 0 <= r.x <= width-r.width and 0 <= r.y <= height-r.height
                        rgb = sp.check_output(['magick', out/f'path-{label}.png', '-crop', f'1x1+{r.x+8}+{r.y+15}', '-depth', '8', 'rgb:-'], timeout=4)
                        assert rgb.hex() == ('dc2626' if focused == 'Archive' else '2563eb'), (label, rgb.hex())
                    return items
            except GLib.Error:
                pass
            time.sleep(.04)
        sp.run(['import', '-window', 'root', out/f'path-{label}-failed.png'], env=env, check=True, timeout=4)
        raise RuntimeError(f'{label}: expected {wanted}/{focused} and {expected}, saw {list(items)}, {frames[-1:]}: {out}')

    def answered(label, event):
        nonlocal result, hits
        result, hits = event, hits + 1
        check(label)

    click(button=3)
    root = check('root', 'Move to')
    assert set(root) == {'Rename', 'Move to', 'Read only', 'Inspect', 'Files'}
    assert not root['Read only'].get_n_actions()
    choose(root['Read only'])
    press('Home', 'Down', 'Return')
    branch = check('branch', 'Back: Move to', 'Projects')
    assert set(branch) == {'Locked', 'Projects', 'Archive', 'Back: Move to'}
    assert not branch['Locked'].get_n_actions()
    retired(root['Move to'])
    press('Right')
    third = check('third', 'Gamma', 'Alpha')
    retired(branch['Projects'])
    press('Right', 'End')
    check('end', 'Gamma', 'Gamma')
    press('Return')
    answered('leaf', '2:1.1.2:Gamma')
    retired(third['Gamma'])
    print('Context menu: disabled branches, retired levels and original index path OK', flush=True)

    click(button=3)
    choose(check('pointer', 'Move to')['Move to'])
    branch = check('locked', 'Locked', 'Projects')
    choose(branch['Locked'])
    projects = bounds(check('still-open', 'Projects')['Projects'])
    for _ in range(2):
        click(projects.x + projects.width//2, projects.y + projects.height//2)
        time.sleep(.14)
    choose(check('return', 'Back: Projects')['Back: Projects'])
    check('returned', 'Archive', 'Projects')
    press('Left')
    check('left', 'Rename', 'Move to')
    press('space', 'Right', 'Escape')
    check('escape-one', 'Locked', 'Projects')
    press('Down')
    choose(check('destructive', 'Archive', 'Archive')['Archive'])
    answered('archived', '2:1.2:Archive')
    click(button=3)
    root = check('spi', 'Files')
    assert root['Move to'].do_action(0)
    assert check('spi-forward', 'Projects', 'Projects')['Back: Move to'].do_action(0)
    assert check('spi-back', 'Inspect', 'Move to')['Inspect'].do_action(0)
    answered('flat', '3:3:Inspect')
    print('Context menu: double-click isolation, pointer, keyboard and AT-SPI back, leaf and flat selection OK', flush=True)

    click(782, 120, 3)
    check('wide', 'Files')
    press('End', 'Right', 'Right', 'Right', 'End')
    last = check('last', 'Back: Documents', 'File 113')
    indicator('last', last['File 113'], True)
    clipped = last['File 95']
    assert bounds(clipped).y < bounds(clipped.get_parent()).y and clipped.do_action(0)
    check('offscreen', 'File 95', 'File 95', first='File 95')
    press('End')
    last = check('again', 'File 113', 'File 113')
    assert last['File 113'].do_action(0)
    answered('file', '113:4.0.0.113:File 113')
    click(button=3)
    press('End', 'Right', 'Right', 'Right')
    first = check('files', 'File 0', 'File 0')
    indicator('files', first['File 0'], False)
    click(160, 215, 5)
    scrolled = check('scrolled', 'File 19', first='File 2')
    assert bounds(first['Back: Documents']).y == bounds(scrolled['Back: Documents']).y
    choose(scrolled['File 2'])
    answered('scrolled-file', '2:4.0.0.2:File 2')
    print('Context menu: four levels, 128 actions, zero indices, wheel and edge placement OK', flush=True)

    click(110, 180)
    phase = 'armed'
    check('armed')
    click(button=3)
    press('Home', 'Down', 'Right', 'Right')
    old = check('old', 'Alpha', 'Alpha')
    phase, cancel = 'updated', 1
    check('updated')
    retired(old['Alpha'])
    click(button=3)
    press('Home', 'Down', 'Right', 'Right')
    new = check('new', 'New', 'New')
    assert 'Alpha' not in new and new['New'].do_action(0)
    answered('fresh', '0:1.1.0:New')
    for y in (320, 390, 460):
        click(110, y, 3)
        time.sleep(.12)
        check(f'invalid-{y}')
    print('Context menu: action replacement, stale reply and invalid tree rejection OK', flush=True)

    click(110, 250)
    modal = 1
    check('dialog')
    click(button=3)
    root = check('modal-root', 'Destination')
    assert set(root) == {'Destination'}
    press('Home', 'Right')
    check('modal-child', 'Busan', '서울')
    press('Escape')
    check('modal-back', 'Destination', 'Destination')
    press('Escape')
    cancel += 1
    check('modal-cancel')
    click(button=3)
    press('Home', 'Right', 'Return')
    answered('modal-answer', '0:0.0:서울')
    width, height = 210, 36
    lib.XResizeWindow(conn, c.c_ulong(window), width, height)
    lib.XSync(conn, 0)
    check('small')
    press('Menu', 'Right', 'End')
    tiny = check('small-child', 'Back: Destination', 'Busan')
    back, leaf = bounds(tiny['Back: Destination']), bounds(tiny['Busan'])
    assert back.x + back.width <= leaf.x and back.y == leaf.y
    choose(tiny['Back: Destination'])
    check('small-back', 'Destination', 'Destination')
    press('Right', 'End')
    choose(check('small-again', 'Busan', 'Busan')['Busan'])
    answered('small-answer', '1:0.1:Busan')
    width, height = 800, 600
    lib.XResizeWindow(conn, c.c_ulong(window), width, height)
    lib.XSync(conn, 0)
    check('large')
    print('Context menu: compact back and selected item visible and clickable OK', flush=True)
    press('Escape')
    modal = 0
    check('restored')
    print('Context menu: modal navigation, root cancellation and Unicode action OK', flush=True)

    for change in ('reflow', 'replace'):
        click(110, 535)
        time.sleep(.15)
        click(button=3)
        press('Home', 'Down', 'Right', 'Right')
        check(change + '-pending', 'New', 'New')
        deadline = time.monotonic() + 4
        while f'Menu blocked {change}' not in log.read_text(errors='replace'):
            if time.monotonic() >= deadline:
                raise RuntimeError(f'Missing menu update: {change}: {log}')
            time.sleep(.02)
        press('Return')
        check(change + '-queued')
        assert f'Menu released {change}' not in log.read_text(errors='replace')
        phase = change
        if change == 'reflow':
            answered(change, '0:1.1.0:New')
        else:
            check(change)
    click(button=3)
    press('Home', 'Down', 'Right', 'Right')
    check('latest', 'Latest', 'Latest')
    press('Return')
    answered('latest-answer', '0:1.1.0:Latest')
    assert log.read_text(errors='replace').count('Skipping invalid or over-budget context menu') == 1
    print('Context menu: queued selection survives reflow but not replacement OK', flush=True)
    return window, None


if __name__ == '__main__':
    run_access(__file__, 'overlays', 'MenuPath', 'MenuPath', exercise)
