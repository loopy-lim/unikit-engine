import re


def check_menus(top, events, modifiers, *, blocked=False):
    (seat, keyboard), = re.findall(r'wl_seat#(\d+)\.get_keyboard\(new id wl_keyboard#(\d+)\)', events)
    presses = []
    held = None
    mods = 0
    for event in re.findall(rf'wl_keyboard#{keyboard}\.(\w+\([^\n)]*\))', events):
        if event.startswith('modifiers('):
            mods = int(event.split(', ')[1])
        elif event.startswith('key('):
            serial, _, code, state = event[4:-1].split(', ')
            if state == '1':
                assert held is None
                presses.append((mods, code, serial))
                held = code
            else:
                assert state == '0' and held == code
                held = None
        elif event.startswith('leave('):
            assert len(presses) == len(modifiers) and held is None
    assert held is None and [m for m, _, _ in presses] == modifiers
    assert all(code == presses[-1][1] for mods, code, _ in presses if mods & 8)
    serials = [serial for mods, _, serial in presses if mods == 8]
    assert len(set(serials)) == len(serials)
    requests = re.findall(r'xdg_toplevel#(\d+)\.show_window_menu\(wl_seat#(\d+), (\d+), 0, 0\)', events)
    assert requests == ([] if blocked else [(top, seat, serial) for serial in serials])


def exercise(win, click, keys, trace):
    top, = re.findall(r'xdg_surface#\d+\.get_toplevel\(new id xdg_toplevel#(\d+)\)', trace())
    start = len(trace())
    keys('-M', 'alt', '-M', 'shift', '-k', 'space', '-m', 'shift', '-k', 'space', '-m', 'alt')
    assert not re.search(r'wl_pointer#\d+\.button\(', trace())
    check_menus(top, trace()[start:], [9, 8])
    start = len(trace())
    click(win, 50, 125, 'down')
    click(win, 260, 125, 'move')
    keys('-M', 'alt', '-k', 'space', '-m', 'alt')
    events = trace()[start:]
    check_menus(top, events, [8], blocked=True)
    assert re.findall(r'wl_pointer#\d+\.button\(\d+, \d+, 272, ([01])\)', events) == ['1']
    before = events.split('.key(', 1)[0]
    assert 'Editor [a😀b] 0:4' in before and 'Editor [ ]' not in events
    click(win, 260, 125, 'up')
    click(win, 260, 125)
    start = len(trace())
    keys('-k', 'Left', '-s', '120', '-M', 'shift', '-k', 'Left', '-m', 'shift', '-s', '350',
         '-M', 'alt', *(['-k', 'space'] * 3), '-P', 'space', '-s', '950', '-m', 'alt',
         '-s', '950', '-p', 'space', '-s', '300', '-k', 'space')
    events = trace()[start:]
    check_menus(top, events, [0, 1, 8, 8, 8, 8, 0])
    frames = [line for line in events.splitlines() if line.startswith('presented 800x600 ')]
    assert any('Editor [a😀b] 1:3' in line and 'k=#' in line for line in frames)
    assert 'Editor [a b] 2:2' in frames[-1] and 'k= 4,#' in frames[-1]
