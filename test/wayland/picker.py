import hashlib
import json
import os
import re
import subprocess as sp
import sys
import time
from contextlib import ExitStack
from pathlib import Path


if not __debug__ or not os.statvfs('/').f_flag & os.ST_RDONLY or Path('/dev/dri').exists() or Path('/dev/input').exists():
    raise SystemExit('Expected a read-only headless sandbox')
assert os.environ['XDG_RUNTIME_DIR'] == '/run/private' and Path.home() == Path('/tmp/home')
assert not os.environ.get('DISPLAY') and not os.environ.get('WAYLAND_SOCKET')
assert re.fullmatch(r'wayland-\d+', os.environ['WAYLAND_DISPLAY'])
assert os.environ['SWAYSOCK'].startswith('/run/private/sway-ipc.')
assert os.environ['DBUS_SESSION_BUS_ADDRESS'].startswith('unix:')
assert os.environ['WLR_BACKENDS'] == 'headless' and os.environ['WLR_RENDERER'] == 'pixman'


def sway(*args):
    return json.loads(sp.check_output(['swaymsg', '-r', *args], timeout=3))


def windows():
    def visit(node):
        if node.get('pid'):
            yield node
        for child in node['nodes'] + node['floating_nodes']:
            yield from visit(child)
    return list(visit(sway('-t', 'get_tree')))


def wait(fn, label, timeout=8):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        value = fn()
        if value:
            return value
        time.sleep(.06)
    raise RuntimeError(label)


def trace(name='host'):
    return Path(f'/tmp/{name}.log').read_text(errors='replace')


def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=4)
        except sp.TimeoutExpired:
            process.kill()
            process.wait(timeout=3)


def bus_ready(name, path, interface):
    result = sp.run(['gdbus', 'introspect', '--session', '--dest', name, '--object-path', path],
                    stdout=sp.PIPE, stderr=sp.DEVNULL, timeout=4)
    return not result.returncode and interface in result.stdout


def surfaces(log):
    roots = re.findall(r'xdg_wm_base#\d+\.get_xdg_surface\(new id xdg_surface#(\d+), wl_surface#(\d+)\)', log)
    tops = re.findall(r'xdg_surface#(\d+)\.get_toplevel\(new id xdg_toplevel#(\d+)\)', log)
    assert [root for root, _ in roots] == [root for root, _ in tops]
    return [surface for _, surface in roots]


def check_parents(host, gtk, count, active):
    parent, = surfaces(host)
    children = surfaces(gtk)
    exports = re.findall(r'zxdg_exporter_v2#\d+\.export_toplevel\(new id zxdg_exported_v2#(\d+), wl_surface#(\d+)\)', host)
    handles = re.findall(r'zxdg_exported_v2#(\d+)\.handle\("([^"\n]+)"\)', host)
    imports = re.findall(r'zxdg_importer_v2#\d+\.import_toplevel\(new id zxdg_imported_v2#(\d+), "([^"\n]+)"\)', gtk)
    attached = re.findall(r'zxdg_imported_v2#(\d+)\.set_parent_of\(wl_surface#(\d+)\)', gtk)
    assert all(len(items) == count for items in (children, exports, handles, imports, attached))
    assert [p for _, p in exports] == [parent] * count
    assert [i for i, _ in exports] == [i for i, _ in handles]
    assert [v for _, v in handles] == [v for _, v in imports]
    assert len(set(v for _, v in handles)) == count
    assert attached == [(i, child) for (i, _), child in zip(imports, children)]
    events = re.findall(r'zxdg_exported_v2#(\d+)\.(handle|destroy)\(', host)
    expected = [(i, event) for i, _ in exports for event in ('handle', 'destroy')]
    assert events == (expected[:-1] if active else expected)
    assert all(0 < len(v) <= 255 and host.count(v) == 1 for _, v in handles)
    assert not any(s in host for s in ('sample one', 'sample%20one', 'saved copy', 'saved%20copy', 'wayland:'))


def keys(*args):
    result = sp.run(['wtype', '-s', '350', *args, '-s', '300'], stderr=sp.DEVNULL, timeout=5)
    assert not result.returncode


def launch(mode):
    cli = ['/cli/node', '/kit/bin/unikit-desktop.mjs']
    project = '/inputs/app'
    if mode in ('legacy', 'dev', 'aot'):
        return [*cli, 'dev', project] + (['--aot'] if mode == 'aot' else []), {}
    sp.run([*cli, 'build', project], stdout=sp.DEVNULL, stderr=sp.DEVNULL, check=True, timeout=30)
    if mode == 'run':
        return [*cli, 'run', project], {}
    assert mode == 'restart' and 'FB_NATIVE_ANIMATED' not in os.environ
    info = json.loads(sp.check_output([*cli, 'doctor', project]))
    cache = Path(info['cache']).resolve()
    build = Path(json.loads((cache / 'latest.json').read_text())).resolve()
    build.relative_to(cache)
    manifest = json.loads((build / 'manifest.json').read_text())
    assert info['app'] == manifest['app'] == 'Picker' and info['host'] == '/host'
    for file, key in [(Path('/host'), 'hostHash'), (build / 'app.aot', 'aot')]:
        with file.open('rb') as f:
            assert hashlib.file_digest(f, 'sha256').hexdigest() == manifest[key]
    return ['/host', f'--aot-program-file={build}/app.aot'], dict(
        FB_APP='Picker', FB_BUNDLE_PATH=str(build / 'app.bundle.js'), FB_STORAGE_PATH='/tmp/picker.sqlite')


output, = sway('-t', 'get_outputs')
assert output['name'] == 'HEADLESS-1' and output['rect'] == dict(x=0, y=0, width=1280, height=800)
keyboard = sys.argv[1].startswith('keys-')
mode = sys.argv[1].removeprefix('keys-')
cmd, extra = launch(mode)
source = Path.home() / 'sample one.txt'
destination = Path.home() / 'saved copy.txt'
source.write_bytes(b'hello world\n')
before = source.stat()
with ExitStack() as stack:
    def start(name, argv, **env):
        log = stack.enter_context(Path(f'/tmp/{name}.log').open('w'))
        process = sp.Popen(argv, stdout=log, stderr=sp.STDOUT, cwd='/inputs/app' if name == 'host' else None,
                           env=dict(os.environ, WAYLAND_DEBUG='client', XDG_CURRENT_DESKTOP='GNOME', **env))
        stack.callback(stop, process)
        return process

    pointer = stack.enter_context(sp.Popen(['/inputs/click'], stdin=sp.PIPE, stdout=sp.PIPE, text=True))
    assert pointer.stdout.readline() == 'POINTER_READY\n'
    if not keyboard:
        gtk = start('gtk', ['/usr/lib/xdg-desktop-portal-gtk'])
        path = '/org/freedesktop/portal/desktop'
        wait(lambda: bus_ready('org.freedesktop.impl.portal.desktop.gtk', path, b'org.freedesktop.impl.portal.FileChooser'), 'GTK portal')
        portal = start('portal', ['/usr/lib/xdg-desktop-portal', '--replace'])
        wait(lambda: bus_ready('org.freedesktop.portal.Desktop', path, b'org.freedesktop.portal.FileChooser'), 'FileChooser portal')
    app = start('host', cmd, **extra)
    ready = 'Editor [a😀b]' if keyboard else 'A Picker ready #0'
    wait(lambda: ready in trace(), 'first frame', 25)
    win, = wait(windows, 'app window')
    assert win['shell'] == 'xdg_shell' and win['name'] == 'UniKit Desktop'
    assert Path(f'/proc/{win["pid"]}/exe').samefile('/host')
    assert '.export_toplevel(' not in trace()
    registries = trace().count('.get_registry(')
    opened = []

    def click(window, x, y, action='click'):
        rect = window['rect']
        print(rect['x'] + x, rect['y'] + y, action, file=pointer.stdin, flush=True)
        assert pointer.stdout.readline() == 'CLICK\n'

    def shutdown(epochs):
        assert sway(f'[con_id={win["id"]}]', 'kill')[0]['success']
        assert app.wait(timeout=8) == 0
        wait(lambda: not windows(), 'window shutdown', 4)
        host = trace()
        assert re.findall(r'^Stopped epoch=(\d+) pending=0 retainedEmitters=0$', host, re.M) == epochs
        for marker in ('RN host status=0', 'JS queue closed abandoned=0', 'Detached callbacks=0 modules=0', 'Native module binding released'):
            assert host.splitlines().count(marker) == 1
        return host

    if keyboard:
        from window_menu import exercise
        exercise(win, click, keys, trace)
        host = shutdown(['1'])
        assert host.count('.show_window_menu(') == 5
        print('WAYLAND_KEY_MENU_OK', mode, 'keyboard requests 5 drag blocked 1')
        sys.exit(0)

    def dialog(title, y, stationary=False):
        start_pos = len(trace())
        click(win, 100, y, 'still' if stationary else 'click')
        if stationary:
            events = trace()[start_pos:]
            assert re.findall(r'wl_pointer#\d+\.button\(\d+, \d+, 272, ([01])\)', events) == ['1', '0']
            assert not re.search(r'wl_pointer#\d+\.(motion|enter)\(', events)

        def find():
            for child in windows():
                if child['pid'] == gtk.pid and child['shell'] == 'xdg_shell' and child['name'] == title and child['focused']:
                    return child
        child = wait(find, title)
        opened.append(title)
        check_parents(trace(), trace('gtk'), len(opened), True)
        return child

    def closed(status):
        wait(lambda: f'A Picker {status}' in trace(), status)
        wait(lambda: [w['id'] for w in windows()] == [win['id']], 'retire dialog')
        check_parents(trace(), trace('gtk'), len(opened), False)

    def pointer_focus(client):
        events = re.findall(r'wl_pointer#\d+\.(enter|leave)\(\d+, wl_surface#(\d+)', trace(client))
        return events[-1] if events else None

    def wait_pointer(host_focus, gtk_focus, label):
        try:
            wait(lambda: pointer_focus('host') == host_focus and pointer_focus('gtk') == gtk_focus, label)
        except RuntimeError:
            for client in ('host', 'gtk'):
                events = re.findall(r'wl_pointer#\d+\.(enter|leave|motion|button)\(', trace(client))
                print(client, 'pointer events:', events[-8:], file=sys.stderr)
            raise

    epochs = ['1']
    if mode == 'restart':
        parent, = surfaces(trace())
        for epoch in ('2', '3'):
            dialog('Open File', 165, stationary=epoch == '3')
            chooser = surfaces(trace('gtk'))[-1]
            wait_pointer(('leave', parent), ('enter', chooser), 'pointer in chooser')
            start_pos = len(trace())
            assert sway(f'[con_id={win["id"]}]', 'focus')[0]['success']
            wait(lambda: any(w['id'] == win['id'] and w['focused'] for w in windows()), 'focus parent')
            wait_pointer(('enter', parent), ('leave', chooser), 'pointer return to parent')
            returned = rf'wl_pointer#\d+\.enter\(\d+, wl_surface#{parent}, 100\.0+, 165\.0+\)'
            assert re.search(returned, trace()[start_pos:])
            keys('-k', 'F5')
            wait(lambda: f'Fabric epoch={epoch} tx=1' in trace()[start_pos:] and 'A Picker ready #0' in trace()[start_pos:], 'restart')
            closed('ready #0')
            assert pointer_focus('host') == ('enter', parent)
            assert not re.search(r'wl_pointer#\d+\.(motion|button)\(', trace()[start_pos:])
            assert windows()[0]['pid'] == app.pid
            assert re.search(r'wl_keyboard#\d+\.leave\(', trace()[start_pos:])
            epochs.append(epoch)
    child = dialog('Open File', 165, stationary=mode == 'restart')
    keys('-M', 'ctrl', '-k', 'l', '-m', 'ctrl', '-s', '180', str(source))
    click(child, child['rect']['width'] - 47, 23)
    closed('single-ok #1')
    if mode != 'legacy':
        click(dialog('Save a Copy', 569), 47, 23)
        closed('save-canceled #2')
        assert not destination.exists()
        child = dialog('Save a Copy', 569)
        keys('-M', 'ctrl', '-k', 'a', '-m', 'ctrl', '-s', '180', str(destination))
        click(child, child['rect']['width'] - 47, 23)
        closed('saved #3')
        assert not destination.is_symlink() and destination.stat().st_mode & 0o777 == 0o600
        assert destination.stat().st_ino != before.st_ino and destination.read_bytes() == b'hello world\n'
    assert source.read_bytes() == b'hello world\n'
    assert (source.stat().st_ino, source.stat().st_mtime_ns) == (before.st_ino, before.st_mtime_ns)
    click(dialog('Select Folder', 515), 47, 23)
    closed('folder-canceled #2' if mode == 'legacy' else 'folder-canceled #4')
    dialog('Open File', 445)
    host = shutdown(epochs)
    assert gtk.poll() is None and portal.poll() is None
    check_parents(host, trace('gtk'), len(opened), False)
    assert host.count('.get_registry(') == registries + 1
    print('WAYLAND_PICKER_OK', mode, 'requests', len(opened), 'registries 1', 'epochs', len(epochs))
