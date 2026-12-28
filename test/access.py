import ctypes as c
from contextlib import contextmanager
import os
from pathlib import Path
import shutil
import subprocess as sp
import sys
import tempfile
import time
from smoke import ROOT, smoke


def exercise(out, lib, conn, env, app):
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi, GLib

    lib.XDefaultRootWindow.restype = c.c_ulong
    root, parent = c.c_ulong(lib.XDefaultRootWindow(conn)), c.c_ulong()
    children, count = c.POINTER(c.c_ulong)(), c.c_uint()
    if not lib.XQueryTree(conn, root, c.byref(root), c.byref(parent), c.byref(children), c.byref(count)) or not count.value:
        raise RuntimeError('No test window')
    lib.XSetInputFocus(conn, c.c_ulong(children[count.value-1]), 2, 0)
    lib.XFree(children)
    lib.XSync(conn, 0)
    context = GLib.MainContext.default()
    desktop = Atspi.get_desktop(0)

    def tree():
        stack = [desktop]
        nodes = {}
        while stack:
            node = stack.pop()
            node.clear_cache()
            nodes[node.get_name()] = node
            stack.extend(filter(None, (node.get_child_at_index(i) for i in range(node.get_child_count()))))
        return nodes

    def wait(names, label):
        deadline = time.monotonic()+7
        observed = {}
        while time.monotonic() < deadline and app.poll() is None:
            while context.pending():
                context.iteration(False)
            try:
                observed = tree()
            except GLib.Error:
                time.sleep(.05)
                continue
            if names <= observed.keys() and label in (out/'host.log').read_text(errors='replace'):
                return observed
            time.sleep(.05)
        raise RuntimeError(f'AT-SPI state missing {label} at {out}')

    nodes = wait({'Advance', 'Unavailable', 'Destination', 'Passcode', 'Original city'}, 'hits=0 focus=0')
    password = nodes['Passcode']
    if password.get_role() != Atspi.Role.PASSWORD_TEXT or 'privacyProbe' in (out/'host.log').read_text(errors='replace'):
        raise RuntimeError('Incorrect password role or exposed diagnostic')
    for name, node in nodes.items():
        if 'privacyProbe' in name or ('Text' in node.get_interfaces() and 'privacyProbe' in node.get_text(0, -1)):
            raise RuntimeError('Unmasked accessible value')
    button = nodes['Advance']
    if button.get_role() != Atspi.Role.PUSH_BUTTON or 'Hidden subtree' in nodes:
        raise RuntimeError('Invalid accessible role or hidden subtree exposed')
    if nodes['Unavailable'].get_state_set().contains(Atspi.StateType.ENABLED):
        raise RuntimeError('Disabled button exposed as enabled')
    box = button.get_extents(Atspi.CoordType.WINDOW)
    if (box.x, box.y, box.width, box.height) != (20, 80, 200, 60):
        raise RuntimeError(f'Unexpected accessible frame {box.x,box.y,box.width,box.height}')
    if not button.grab_focus():
        raise RuntimeError('AT-SPI focus was rejected')
    button = wait({'Advance'}, 'hits=0 focus=1')['Advance']
    if not button.get_state_set().contains(Atspi.StateType.FOCUSED):
        raise RuntimeError('AT-SPI focus state missing')
    if not button.do_action(0):
        raise RuntimeError('AT-SPI activation rejected')
    nodes = wait({'Advance', 'New city'}, 'hits=1 focus=1')
    if 'Original city' in nodes:
        raise RuntimeError('Stale accessible after React update')
    if not nodes['Advance'].do_action(0):
        raise RuntimeError('Could not open modal via AT-SPI')
    modal = wait({'Return to city'}, 'hits=2 focus=1')
    if set(modal) & {'Passcode', 'Destination', 'Advance', 'New city'}:
        raise RuntimeError('Background exposed to accessibility while modal is visible')
    if not modal['Return to city'].get_state_set().contains(Atspi.StateType.FOCUSED):
        raise RuntimeError('Missing initial dialog focus')
    if not modal['Return to city'].do_action(0):
        raise RuntimeError('Could not dismiss modal via AT-SPI')
    restored = wait({'Advance', 'Passcode'}, 'hits=3 focus=1')
    if 'Return to city' in restored or not restored['Advance'].get_state_set().contains(Atspi.StateType.FOCUSED):
        raise RuntimeError('Accessible focus not restored after modal dismissal')
    print('AT-SPI roles, password, bounds, disabled, focus, activation, hidden, replacement and modal restoration OK')
    xt = c.CDLL('libXtst.so.6')
    xt.XTestFakeMotionEvent(conn, -1, 320, 380, 0)
    for down in (1, 0):
        xt.XTestFakeButtonEvent(conn, 3, down, 0)
    lib.XSync(conn, 0)
    names = {'Rename', 'Locked', 'Archive'}
    menu = wait(names, 'hits=3 focus=1')
    archive = menu['Archive']
    if archive.get_role() != Atspi.Role.MENU_ITEM or archive.get_parent().get_role() != Atspi.Role.MENU:
        raise RuntimeError('Missing accessible menu roles')
    if menu['Locked'].get_state_set().contains(Atspi.StateType.ENABLED) or 'Advance' in menu:
        raise RuntimeError('Invalid menu disability or background exposure')
    if not archive.grab_focus():
        raise RuntimeError('Menu item focus was rejected')
    deadline = time.monotonic() + 4
    while time.monotonic() < deadline:
        item = wait(names, 'hits=3 focus=1')['Archive']
        state = item.get_state_set()
        if state.contains(Atspi.StateType.FOCUSED) and state.contains(Atspi.StateType.SELECTED):
            break
        time.sleep(.04)
    else:
        raise RuntimeError('No accessible menu selection')
    if not item.do_action(0):
        raise RuntimeError('Menu activation failed')
    restored = wait({'Advance'}, 'hits=4 focus=1')
    if names & restored.keys() or not restored['Advance'].get_state_set().contains(Atspi.StateType.FOCUSED):
        raise RuntimeError('Accessible focus not restored after menu dismissal')
    print('AT-SPI menu roles, disabled state, selection, action and focus restoration OK')


@contextmanager
def access_session(script):
    if len(sys.argv) < 2 or sys.argv[1] != '--session':
        with tempfile.TemporaryDirectory(prefix='a.') as tmp:
            env = dict(os.environ, XDG_RUNTIME_DIR=tmp, XDG_CONFIG_HOME=tmp+'/config', GSETTINGS_BACKEND='memory')
            for key in ('DISPLAY', 'WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'AT_SPI_BUS_ADDRESS', 'DBUS_SESSION_BUS_ADDRESS', 'NO_AT_BRIDGE'):
                env.pop(key, None)
            sp.run(['dbus-run-session', '--', sys.executable, '-B', script, '--session', *sys.argv[1:]], env=env, check=True, timeout=130)
        sys.exit(0)
    sp.run(['gdbus', 'call', '--session', '--dest', 'org.a11y.Bus', '--object-path', '/org/a11y/bus', '--method', 'org.freedesktop.DBus.Properties.Set', 'org.a11y.Status', 'IsEnabled', '<true>'], check=True, timeout=5)
    registry = sp.Popen(['/usr/lib/at-spi2-registryd'])
    try:
        yield
    finally:
        registry.terminate()
        registry.wait(timeout=5)


def run_access(script, deps, name, expected, interact, *, restart=None):
    with access_session(script):
        with tempfile.TemporaryDirectory(prefix='unikit-access-') as tmp:
            project = Path(tmp)
            os.environ['XDG_CACHE_HOME'] = tmp+'/cache'
            for dependency in ('package.json', 'bun.lock'):
                shutil.copyfile(ROOT/'test'/deps/dependency, project/dependency)
            shutil.copyfile(Path(script).with_suffix('')/'index.js', project/'index.js')
            (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
            (project/'app.json').write_text('{"name":"' + name + '"}')
            sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
            modes = ('dev', 'aot', 'standalone') if restart else ('dev', 'aot')
            for mode in sys.argv[2:] or modes:
                callback = restart if restart and mode == 'standalone' else interact
                smoke(mode, str(project), expected, callback)


if __name__ == '__main__':
    run_access(__file__, 'overlays', 'Access', 'Access', exercise)
