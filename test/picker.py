from contextlib import ExitStack
import ctypes as c
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import sys
import tempfile
import time
from smoke import ROOT, restart_surface, smoke

FRAME = re.compile(r'^presented 800x600 A Picker (\S+) #(\d+)$')


class XWindowAttributes(c.Structure):
    _fields_ = [
        ('x', c.c_int),
        ('y', c.c_int),
        ('width', c.c_int),
        ('height', c.c_int),
        ('border_width', c.c_int),
        ('depth', c.c_int),
        ('visual', c.c_void_p),
        ('root', c.c_ulong),
        ('c_class', c.c_int),
        ('bit_gravity', c.c_int),
        ('win_gravity', c.c_int),
        ('backing_store', c.c_int),
        ('backing_planes', c.c_ulong),
        ('backing_pixel', c.c_ulong),
        ('save_under', c.c_int),
        ('colormap', c.c_ulong),
        ('map_installed', c.c_int),
        ('map_state', c.c_int),
        ('all_event_masks', c.c_long),
        ('your_event_mask', c.c_long),
        ('do_not_propagate_mask', c.c_long),
        ('override_redirect', c.c_int),
        ('screen', c.c_void_p),
    ]


def configure_x11(lib, xt):
    lib.XDefaultRootWindow.argtypes = [c.c_void_p]
    lib.XDefaultRootWindow.restype = c.c_ulong
    lib.XQueryTree.argtypes = [
        c.c_void_p, c.c_ulong, c.POINTER(c.c_ulong), c.POINTER(c.c_ulong),
        c.POINTER(c.POINTER(c.c_ulong)), c.POINTER(c.c_uint),
    ]
    lib.XQueryTree.restype = c.c_int
    lib.XGrabServer.argtypes = [c.c_void_p]
    lib.XUngrabServer.argtypes = [c.c_void_p]
    lib.XGetWindowAttributes.argtypes = [c.c_void_p, c.c_ulong, c.POINTER(XWindowAttributes)]
    lib.XGetWindowAttributes.restype = c.c_int
    lib.XTranslateCoordinates.argtypes = [
        c.c_void_p, c.c_ulong, c.c_ulong, c.c_int, c.c_int,
        c.POINTER(c.c_int), c.POINTER(c.c_int), c.POINTER(c.c_ulong),
    ]
    lib.XTranslateCoordinates.restype = c.c_int
    lib.XGetTransientForHint.argtypes = [c.c_void_p, c.c_ulong, c.POINTER(c.c_ulong)]
    lib.XGetTransientForHint.restype = c.c_int
    lib.XRaiseWindow.argtypes = [c.c_void_p, c.c_ulong]
    lib.XRaiseWindow.restype = c.c_int
    lib.XMoveWindow.argtypes = [c.c_void_p, c.c_ulong, c.c_int, c.c_int]
    lib.XMoveWindow.restype = c.c_int
    lib.XSetInputFocus.argtypes = [c.c_void_p, c.c_ulong, c.c_int, c.c_ulong]
    lib.XSetInputFocus.restype = c.c_int
    lib.XFree.argtypes = [c.c_void_p]
    lib.XFree.restype = c.c_int
    lib.XSync.argtypes = [c.c_void_p, c.c_int]
    lib.XSync.restype = c.c_int
    lib.XStringToKeysym.argtypes = [c.c_char_p]
    lib.XStringToKeysym.restype = c.c_ulong
    lib.XKeysymToKeycode.argtypes = [c.c_void_p, c.c_ulong]
    lib.XKeysymToKeycode.restype = c.c_ubyte
    lib.XKeycodeToKeysym.argtypes = [c.c_void_p, c.c_ubyte, c.c_int]
    lib.XKeycodeToKeysym.restype = c.c_ulong
    xt.XTestFakeMotionEvent.argtypes = [c.c_void_p, c.c_int, c.c_int, c.c_int, c.c_ulong]
    xt.XTestFakeMotionEvent.restype = c.c_int
    xt.XTestFakeButtonEvent.argtypes = [c.c_void_p, c.c_uint, c.c_int, c.c_ulong]
    xt.XTestFakeButtonEvent.restype = c.c_int
    xt.XTestFakeKeyEvent.argtypes = [c.c_void_p, c.c_uint, c.c_int, c.c_ulong]
    xt.XTestFakeKeyEvent.restype = c.c_int


def wait_bus_name(env, name, timeout=10.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        res = sp.run(
            ['gdbus', 'call', '--session', '--dest', 'org.freedesktop.DBus',
             '--object-path', '/org/freedesktop/DBus',
             '--method', 'org.freedesktop.DBus.NameHasOwner', name],
            env=env, capture_output=True, text=True, timeout=5,
        )
        if res.returncode == 0 and '(true,)' in res.stdout:
            return
        time.sleep(.05)
    raise RuntimeError(f'D-Bus name not owned in time: {name}')


def wait_filechooser_interface(env, timeout=10.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        res = sp.run(
            ['gdbus', 'introspect', '--session',
             '--dest', 'org.freedesktop.portal.Desktop',
             '--object-path', '/org/freedesktop/portal/desktop'],
            env=env, capture_output=True, text=True, timeout=5,
        )
        if res.returncode == 0 and 'org.freedesktop.portal.FileChooser' in res.stdout:
            return
        time.sleep(.05)
    raise RuntimeError('org.freedesktop.portal.FileChooser interface unavailable')


def terminate_proc(proc):
    if proc.poll() is not None:
        return
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except sp.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=5)


def make_exercise(lifetime, mode):
    def exercise(out, lib, conn, env, app):
        xt = c.CDLL('libXtst.so.6')
        configure_x11(lib, xt)
        log = out / 'host.log'
        root = lib.XDefaultRootWindow(conn)

        portal_env = dict(
            env,
            GDK_BACKEND='x11',
            NO_AT_BRIDGE='1',
            GIO_USE_VFS='local',
            GSETTINGS_BACKEND='memory',
            XDG_CURRENT_DESKTOP='GNOME',
            LC_ALL='C.utf8',
            LANG='C.utf8',
        )
        portal_log = lifetime.enter_context((out / 'portal.log').open('w'))

        def start_portal():
            gtk_portal = sp.Popen(
                ['/usr/lib/xdg-desktop-portal-gtk'], cwd=portal_env['HOME'],
                env=portal_env, stdout=portal_log, stderr=portal_log,
            )
            lifetime.callback(terminate_proc, gtk_portal)
            wait_bus_name(portal_env, 'org.freedesktop.impl.portal.desktop.gtk')
            portal = sp.Popen(
                ['/usr/lib/xdg-desktop-portal', '--replace'], cwd=portal_env['HOME'],
                env=portal_env, stdout=portal_log, stderr=portal_log,
            )
            lifetime.callback(terminate_proc, portal)
            wait_bus_name(portal_env, 'org.freedesktop.portal.Desktop')
            wait_filechooser_interface(portal_env)
            return gtk_portal, portal

        gtk_portal, portal = start_portal()

        folder = Path.home()
        if folder.parent != Path(env['XDG_RUNTIME_DIR']).parent or folder.name != 'home':
            raise RuntimeError('Expected private picker home')
        (folder / '한.json').unlink(missing_ok=True)
        (folder / '00-skip.bin').write_bytes(b'\x00\x01\x02\x03')
        (folder / 'sample one.txt').write_text('hello world\n', encoding='utf-8')

        def top_windows():
            r, p = c.c_ulong(), c.c_ulong()
            children, count = c.POINTER(c.c_ulong)(), c.c_uint()
            lib.XGrabServer(conn)
            try:
                if not lib.XQueryTree(conn, root, c.byref(r), c.byref(p), c.byref(children), c.byref(count)):
                    raise RuntimeError('Cannot enumerate picker windows')
                wins = []
                for i in range(count.value):
                    win = children[i]
                    attr = XWindowAttributes()
                    if lib.XGetWindowAttributes(conn, win, c.byref(attr)) and attr.map_state == 2:
                        rx, ry, child = c.c_int(), c.c_int(), c.c_ulong()
                        lib.XTranslateCoordinates(conn, win, root, 0, 0, c.byref(rx), c.byref(ry), c.byref(child))
                        wins.append((win, rx.value, ry.value, attr.width, attr.height))
                return wins
            finally:
                lib.XUngrabServer(conn)
                lib.XSync(conn, 0)
                if children:
                    lib.XFree(children)

        viewable = [w for w in top_windows() if w[3] >= 200 and w[4] >= 150]
        if not viewable:
            raise RuntimeError('Missing desktop app window')
        app_win = viewable[-1][0]

        def focus(win):
            lib.XRaiseWindow(conn, win)
            lib.XSetInputFocus(conn, win, 2, 0)
            lib.XSync(conn, 0)
            time.sleep(.1)

        def latest():
            frames = [m.groups() for m in map(FRAME.match, log.read_text(errors='replace').splitlines()) if m]
            return frames[-1] if frames else ('ready', '0')

        def wait_status(expected, prev_seq, timeout=8.0):
            deadline = time.monotonic() + timeout
            while app.poll() is None and time.monotonic() < deadline:
                status, seq = latest()
                if seq != prev_seq:
                    print(mode, f'{status} #{seq}', flush=True)
                    if status != expected:
                        raise RuntimeError(f'Expected Picker {expected}, observed {status} #{seq}: {log}')
                    return seq
                time.sleep(.05)
            raise RuntimeError(f'Picker status {expected} not observed (last={latest()}): {log}')

        def click(x, y):
            xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
            lib.XSync(conn, 0)
            time.sleep(.04)
            xt.XTestFakeButtonEvent(conn, 1, 1, 0)
            xt.XTestFakeButtonEvent(conn, 1, 0, 0)
            lib.XSync(conn, 0)

        def send_key(sym_name, *, ctrl=False, alt=False, shift=False):
            mods = []
            if ctrl:
                mods.append('Control_L')
            if alt:
                mods.append('Alt_L')
            if shift:
                mods.append('Shift_L')
            names = mods + [sym_name]
            codes = []
            for name in names:
                ks = lib.XStringToKeysym(name.encode())
                code = lib.XKeysymToKeycode(conn, ks) if ks else 0
                if not code:
                    raise RuntimeError(f'Unknown X11 key: {name}')
                codes.append(code)
            for code in codes:
                xt.XTestFakeKeyEvent(conn, code, 1, 0)
            lib.XSync(conn, 0)
            time.sleep(.03)
            for code in reversed(codes):
                xt.XTestFakeKeyEvent(conn, code, 0, 0)
            lib.XSync(conn, 0)
            time.sleep(.03)

        def wait_dialog(timeout=10.0):
            deadline = time.monotonic() + timeout
            seen_mismatch = None
            while app.poll() is None and time.monotonic() < deadline:
                for win, dx, dy, dw, dh in top_windows():
                    if win != app_win and dw >= 200 and dh >= 150:
                        transient = c.c_ulong(0)
                        if lib.XGetTransientForHint(conn, win, c.byref(transient)) and transient.value == app_win:
                            return win, dx, dy, dw, dh
                        seen_mismatch = (win, transient.value)
                time.sleep(.05)
            if seen_mismatch is not None:
                win, owner = seen_mismatch
                raise RuntimeError(
                    f'Portal dialog {hex(win)} transient_for={hex(owner)} != app {hex(app_win)}'
                )
            raise RuntimeError(f'GTK portal file dialog did not appear: {out}')

        def wait_dialog_gone(dialog_win, timeout=8.0):
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                if all(w[0] != dialog_win for w in top_windows()):
                    return
                time.sleep(.05)
            sp.run(['import', '-window', 'root', out/'dialog-failure.png'], env=env, timeout=5)
            raise RuntimeError(f'GTK portal file dialog {hex(dialog_win)} did not close')

        def open_directory(dialog_win, dx, dy, dw, name):
            focus(dialog_win)
            send_key('Home', alt=True)
            time.sleep(.5)
            sp.run(['import', '-window', 'root', out/f'{name}-chooser.png'], env=env, timeout=5, check=True)
            if not any(w[0] == dialog_win for w in top_windows()):
                raise RuntimeError('Chooser closed before selection')
            click(dx + dw // 2, dy + 84)
            time.sleep(.15)

        seq = latest()[1]

        focus(app_win)
        click(100, 95)
        seq = wait_status('rejects-ok', seq)

        def single(previous):
            focus(app_win)
            click(100, 165)
            dialog, dx, dy, dw, dh = wait_dialog()
            open_directory(dialog, dx, dy, dw, 'single')
            send_key('Home')
            time.sleep(.1)
            send_key('Return')
            wait_dialog_gone(dialog)
            return wait_status('single-ok', previous)

        seq = single(seq)

        def cancel(dialog, width, height):
            lib.XMoveWindow(conn, dialog, 0, 0)
            focus(dialog)
            click(width - 150, height - 24)
            wait_dialog_gone(dialog)

        def export_dialog():
            focus(app_win)
            click(100, 569)
            dialog, _, _, dw, dh = wait_dialog()
            lib.XMoveWindow(conn, dialog, 0, 0)
            focus(dialog)
            send_key('Home', alt=True)
            time.sleep(.5)
            return dialog, dw, dh

        def lose_portal(dialog, expected, previous):
            nonlocal gtk_portal, portal
            terminate_proc(portal)
            current = wait_status(expected, previous)
            terminate_proc(gtk_portal)
            wait_dialog_gone(dialog)
            gtk_portal, portal = start_portal()
            return current

        def verify_trace():
            trace = log.read_text(errors='replace')
            for secret in ('saved%20copy', 'saved copy', 'sample%20one', 'sample one', '%ED%95%9C', '한.json', '00-skip.bin', '한 folder'):
                if secret in trace:
                    raise RuntimeError(f'Private file detail leaked into host log: {log}')
            assert 'TurboModule RNDocumentPicker: installed' in trace
            if gtk_portal.poll() is not None or portal.poll() is not None:
                raise RuntimeError('Portal process died before shutdown verification')
            return trace

        if entry == 'modern.js':
            target = folder / 'saved copy.txt'
            source = folder / 'sample one.txt'
            assert not target.exists()
            before = source.stat()

            def intact():
                after = source.stat()
                assert (before.st_ino, before.st_mtime_ns, before.st_size) == (after.st_ino, after.st_mtime_ns, after.st_size)
                assert not target.exists() and source.read_bytes() == b'hello world\n'

            if mode == 'standalone':
                for epoch in (2, 3):
                    dialog, *_ = export_dialog()
                    focus(app_win)
                    restart_surface(lib, conn, app, log, epoch)
                    wait_dialog_gone(dialog)
                    assert wait_status('ready', seq) == '0'
                    intact()
                    seq = single('0')
                cancel(*export_dialog())
                wait_status('save-canceled', seq)
                final_dialog, *_ = export_dialog()

                def export_closed():
                    wait_dialog_gone(final_dialog, timeout=3)
                    intact()
                    trace = verify_trace()
                    assert trace.count('Picker export reply\n') == 1
                    assert re.findall(r'Stopped epoch=(\d+) pending=0 retainedEmitters=0', trace) == ['1', '2', '3']
                    print('Standalone AOT: export retired on two restarts, fresh cancel and active shutdown OK')
                return app_win, export_closed

            dialog, dw, dh = export_dialog()
            lib.XMoveWindow(conn, dialog, 260, 0)
            focus(app_win)
            click(100, 375)
            seq = wait_status('busy-ok', seq)
            cancel(dialog, dw, dh)
            seq = wait_status('save-canceled', seq)
            intact()
            dialog, *_ = export_dialog()
            seq = lose_portal(dialog, 'export-err:FAILED_TO_SHOW_PICKER', seq)
            intact()
            dialog, dw, dh = export_dialog()
            click(dw - 55, dh - 24)
            deadline = time.monotonic() + 4
            while time.monotonic() < deadline:
                confirmations = [w for w in top_windows() if w[0] not in (dialog, app_win) and w[3] >= 200 and w[4] > 80]
                if confirmations:
                    break
                time.sleep(.05)
            sp.run(['import', '-window', 'root', out/'replace-chooser.png'], env=env, timeout=5, check=True)
            assert len(confirmations) == 1, (out, confirmations)
            confirm, _, _, cw, ch = confirmations[0]
            lib.XMoveWindow(conn, confirm, 0, 0)
            focus(confirm)
            click(cw - 55, ch - 24)
            wait_dialog_gone(dialog)
            seq = wait_status('save-exists', seq)
            intact()
            print(mode, 'No implicit move, cancel, portal recovery and overwrite refusal OK', flush=True)
            dialog, dw, dh = export_dialog()
            sp.run(['import', '-window', 'root', out/'save-chooser.png'], env=env, timeout=5, check=True)
            click(125, 25)
            send_key('a', ctrl=True)
            for ch in 'saved copy.txt':
                send_key({' ': 'space', '.': 'period'}.get(ch, ch))
            send_key('Return')
            wait_dialog_gone(dialog)
            seq = wait_status('saved', seq)
            assert target.read_bytes() == source.read_bytes() == b'hello world\n'
            assert target.stat().st_ino != source.stat().st_ino and target.stat().st_mode & 0o077 == 0
            target.unlink()
            intact()
            print(mode, 'Explicit export copy and original bytes OK', flush=True)

        (folder / '한.json').write_text('{"ok":true}', encoding='utf-8')
        focus(app_win)
        click(100, 235)
        dialog, dx, dy, dw, dh = wait_dialog()
        open_directory(dialog, dx, dy, dw, 'multi')
        send_key('a', ctrl=True)
        time.sleep(.15)
        send_key('Return')
        wait_dialog_gone(dialog)
        seq = wait_status('multi-ok', seq)

        focus(app_win)
        click(100, 305)
        dialog, _, _, dw, dh = wait_dialog()
        cancel(dialog, dw, dh)
        seq = wait_status('cancel-ok', seq)

        focus(app_win)
        click(100, 375)
        dialog, _, _, dw, dh = wait_dialog()
        lib.XMoveWindow(conn, dialog, 260, 40)
        lib.XSync(conn, 0)
        focus(app_win)
        click(100, 375)
        seq = wait_status('busy-ok', seq)
        if entry == 'modern.js':
            click(100, 569)
            seq = wait_status('save-busy', seq)
            intact()
            print(mode, 'SaveFile and OpenFile exclude one another OK', flush=True)
        if all(w[0] != dialog for w in top_windows()):
            raise RuntimeError('Active portal dialog closed unexpectedly on busy rejection')
        cancel(dialog, dw, dh)
        seq = wait_status('busy-first-canceled', seq)

        for name in ('00-skip.bin', 'sample one.txt', '한.json'):
            (folder / name).unlink()
        directory = folder / '한 folder'
        directory.mkdir()
        focus(app_win)
        click(100, 515)
        dialog, dx, dy, dw, dh = wait_dialog()
        open_directory(dialog, dx, dy, dw, 'folder')
        sp.run(['import', '-window', 'root', out/'selected-folder-chooser.png'], env=env, timeout=5, check=True)
        lib.XMoveWindow(conn, dialog, 0, 0)
        focus(dialog)
        click(dw - 55, dh - 24)
        wait_dialog_gone(dialog)
        seq = wait_status('folder-ok', seq)
        focus(app_win)
        click(100, 515)
        dialog, _, _, dw, dh = wait_dialog()
        cancel(dialog, dw, dh)
        seq = wait_status('folder-canceled', seq)
        directory.rmdir()
        print(mode, 'RNDocumentPicker: folder selection and cancellation OK', flush=True)

        focus(app_win)
        click(100, 515)
        dialog, *_ = wait_dialog()
        seq = lose_portal(dialog, 'folder-err:FAILED_TO_SHOW_PICKER', seq)
        focus(app_win)
        click(100, 305)
        dialog, _, _, dw, dh = wait_dialog()
        cancel(dialog, dw, dh)
        wait_status('cancel-ok', seq)
        print(mode, 'RNDocumentPicker: portal loss and recovery OK', flush=True)

        focus(app_win)
        click(100, 445)
        final_dialog, *_ = wait_dialog()

        print(mode, 'RNDocumentPicker portal filters, single, multi, cancel, busy, rejects OK', flush=True)

        def ensure_closed():
            wait_dialog_gone(final_dialog, timeout=3)
            trace = verify_trace()
            assert trace.count('Picker export reply\n') == (5 if entry == 'modern.js' else 0)
            print(mode, 'Open chooser disappeared after parent shutdown OK', flush=True)
        return app_win, ensure_closed

    return exercise


if __name__ == '__main__':
    if not __debug__:
        raise SystemExit('Picker checks require Python assertions')
    if len(sys.argv) < 2 or sys.argv[1] != '--session':
        storage = ROOT / '.build/test-tmp'
        storage.mkdir(parents=True, exist_ok=True)
        if storage.resolve() != storage:
            raise RuntimeError('Expected local picker test storage')
        with tempfile.TemporaryDirectory(prefix='p.', dir=storage) as tmp:
            base = Path(tmp)
            for sub in ('run', 'config/xdg-desktop-portal', 'data', 'cache', 'home'):
                (base / sub).mkdir(parents=True, exist_ok=True)
            (base / 'config/xdg-desktop-portal/portals.conf').write_text('[preferred]\ndefault=gtk\n')
            env = dict(
                os.environ,
                HOME=str(base / 'home'), TMPDIR=str(base),
                PATH=str(Path(shutil.which('node')).resolve().parent) + os.pathsep + os.environ['PATH'],
                __EGL_VENDOR_LIBRARY_FILENAMES='/usr/share/glvnd/egl_vendor.d/50_mesa.json',
                LIBGL_ALWAYS_SOFTWARE='1', GALLIUM_DRIVER='llvmpipe',
                BUN_INSTALL_CACHE_DIR=os.environ.get('BUN_INSTALL_CACHE_DIR', str(Path.home()/'.bun/install/cache')),
                XDG_RUNTIME_DIR=str(base / 'run'),
                XDG_CONFIG_HOME=str(base / 'config'),
                XDG_DATA_HOME=str(base / 'data'),
                XDG_CACHE_HOME=str(base / 'cache'),
                XDG_CURRENT_DESKTOP='GNOME',
                GSETTINGS_BACKEND='memory',
                GIO_USE_VFS='local',
                NO_AT_BRIDGE='1',
                LC_ALL='C.utf8',
                LANG='C.utf8',
            )
            for key in ('DISPLAY', 'WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'AT_SPI_BUS_ADDRESS',
                        'DBUS_SESSION_BUS_ADDRESS', 'GTK_USE_PORTAL'):
                env.pop(key, None)
            fixture = Path(__file__).with_suffix('')
            project = base / 'app'
            project.mkdir()
            for name in ('package.json', 'bun.lock'):
                shutil.copyfile(fixture / name, project / name)
            (project / 'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
            (project / 'app.json').write_text('{"name":"Picker"}')
            sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile', '--backend=copyfile'],
                   cwd=project, env=env, check=True, timeout=180, stdout=sp.DEVNULL)
            logs = Path(tempfile.mkdtemp(prefix='unikit-picker-'))
            env['TMPDIR'] = str(logs)
            for entry in ('index.js', 'modern.js'):
                shutil.copyfile(fixture / entry, project / 'index.js')
                sp.run(
                    ['bwrap', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', '--tmpfs', '/run',
                     '--bind', base, base, '--bind', logs, logs, '--unshare-ipc', '--unshare-pid', '--die-with-parent', '--',
                     'dbus-run-session', '--', sys.executable, '-B', __file__, '--session', entry, *sys.argv[1:]],
                    env=env, check=True, timeout=240,
                )
            shutil.rmtree(logs)
        sys.exit(0)

    if not (os.statvfs(ROOT).f_flag & os.ST_RDONLY) or not os.environ.get('DBUS_SESSION_BUS_ADDRESS'):
        raise RuntimeError('Expected isolated picker session')
    project = Path.home().parent / 'app'
    entry = sys.argv[2]
    if entry not in ('index.js', 'modern.js'):
        raise RuntimeError('Unknown picker fixture')
    modes = sys.argv[3:] or ('dev', 'aot')
    if entry == 'modern.js' and 'aot' in modes:
        modes = [*modes, 'standalone']
    for mode in modes:
        with ExitStack() as lifetime:
            smoke(mode, str(project), 'Picker ready', make_exercise(lifetime, mode), screen='1440x1200x24')
        if mode != 'standalone':
            package = '@react-native-documents/picker@12.1.0' if entry == 'modern.js' else 'react-native-document-picker@9.3.1'
            print(mode, package, 'open, directory, metadata and cancellation OK', flush=True)
