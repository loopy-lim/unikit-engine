import ctypes as c
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import tempfile
import time
from smoke import ROOT, focus_window, restart_surface, smoke


NAME = 'org.freedesktop.Notifications'
BUTTONS = 'Permission Listen Keep Open List Remove Clear Unlisten Invalid Limit Abandon Dismiss Cancel Fatal'.split()


class ExpectedFatal(Exception):
    pass


def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=3)
        except sp.TimeoutExpired:
            process.kill()
            process.wait(timeout=3)


class PrivateServer:
    def __init__(self, directory):
        self.socket = directory/'bus'
        self.log = directory/'service.log'
        self.process = None

    def start(self):
        assert self.process is None and self.socket.is_socket()
        args = ['bwrap', '--dev', '/dev', '--proc', '/proc', '--ro-bind', '/usr', '/usr', '--ro-bind', '/etc', '/etc',
                '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib', '/lib64', '--symlink', 'usr/bin', '/bin',
                '--tmpfs', '/tmp', '--tmpfs', '/run', '--unshare-pid', '--unshare-ipc', '--unshare-net', '--die-with-parent',
                '--ro-bind', self.socket, '/tmp/bus', '--ro-bind', ROOT/'test/notifications/shell.qml', '/fixture/shell.qml',
                '--chdir', '/tmp', '--clearenv', '--setenv', 'PATH', '/usr/bin', '--setenv', 'HOME', '/tmp/home',
                '--setenv', 'XDG_RUNTIME_DIR', '/tmp/runtime', '--setenv', 'XDG_CONFIG_HOME', '/tmp/config',
                '--setenv', 'DBUS_SESSION_BUS_ADDRESS', 'unix:path=/tmp/bus', '--setenv', 'GSETTINGS_BACKEND', 'memory',
                '--setenv', 'QT_QPA_PLATFORM', 'offscreen', '--setenv', 'QT_QUICK_BACKEND', 'software',
                '--setenv', 'QT_XCB_GL_INTEGRATION', 'none', '--setenv', 'LC_ALL', 'C.utf8', '--', 'bash', '-ec',
                'mkdir -m 700 /tmp/{home,runtime,config}; exec qs -p /fixture/shell.qml --no-color']
        with self.log.open('a') as stream:
            self.process = sp.Popen(args, stdout=stream, stderr=sp.STDOUT)
        sp.run(['gdbus', 'wait', '--session', '--timeout', '5', NAME], check=True, timeout=7)
        assert self.process.poll() is None

    def stop(self):
        if self.process:
            stop(self.process)
            self.process = None

    def count(self, marker):
        trace = self.log.read_text(errors='replace')
        if 'NOTICE_MISMATCH' in trace or 'noticePrivate7' in trace or 'ERROR' in trace:
            raise RuntimeError('Private service rejected notification metadata')
        return trace.count('NOTICE_' + marker)

    def wait(self, marker, expected):
        end = time.monotonic() + 4
        while self.count(marker) < expected and time.monotonic() < end:
            time.sleep(.02)
        if self.count(marker) != expected:
            raise RuntimeError(f'Incorrect service transition {marker}, expected {expected}')

    def mark(self):
        return self.log.stat().st_size

    def sequence(self, offset):
        with self.log.open('rb') as stream:
            stream.seek(offset)
            trace = stream.read().decode(errors='replace').rpartition('\n')[0]
        if 'NOTICE_MISMATCH' in trace or 'noticePrivate7' in trace or 'ERROR' in trace:
            raise RuntimeError('Private service rejected notification metadata')
        return re.findall(r'(?<!\w)NOTICE_(?:RECEIVED|CLOSED)_(?:Open|Keep)(?!\w)', trace)


def exercise(server, mode):
    def interact(out, lib, conn, env, app):
        xt = c.CDLL('libXtst.so.6')
        log = out/'host.log'
        xt.XTestFakeMotionEvent(conn, -1, 80, 140, 0)
        window = focus_window(lib, conn)

        def trace():
            raw = log.read_text(errors='replace')
            if any(v in raw for v in ('noticePrivate7', 'A <b>', 'Notice state failed', 'Notice state bad-', 'RN exception fatal=1')):
                raise RuntimeError(f'Notification error or payload leak: {log}')
            return raw

        def wait(marker, count):
            deadline = time.monotonic() + 5
            while app.poll() is None and time.monotonic() < deadline:
                if trace().count('Notice state ' + marker + '\n') == count:
                    return
                time.sleep(.025)
            raise RuntimeError(f'Missing notification state {marker} #{count}: {log}')

        def click(button):
            row, column = divmod(BUTTONS.index(button), 4)
            xt.XTestFakeMotionEvent(conn, -1, 90 + column*190, 138 + row*76, 0)
            for down in (1, 0):
                xt.XTestFakeButtonEvent(conn, 1, down, 0)
            lib.XSync(conn, 0)

        def touch(button, marker):
            count = trace().count('Notice state ' + marker + '\n')
            click(button)
            wait(marker, count + 1)

        def shot(label, opened):
            color = '168057' if opened else 'cedae9'
            path = out/f'notice-{label}.png'
            deadline = time.monotonic()+4
            while time.monotonic() < deadline:
                sp.run(['import', '-window', 'root', path], check=True, env=env, timeout=4)
                rgb = sp.check_output(['magick', path, '-crop', '1x1+740+85', '-depth', '8', 'rgb:-'], timeout=4)
                if rgb.hex() == color and trace().count('Notice state opened\n') == opened:
                    return
                time.sleep(.05)
            raise RuntimeError(f'Incorrect number of visible notification actions: {path}')

        def send(name):
            before = server.count('RECEIVED_' + name)
            touch(name, 'sent-' + name)
            server.wait('RECEIVED_' + name, before + 1)

        def listed(count):
            deadline = time.monotonic()+4
            while app.poll() is None and time.monotonic() < deadline:
                before = len(trace())
                click('List')
                while time.monotonic() < deadline:
                    result = re.search(r'Notice state count-(\d+)\n', trace()[before:])
                    if result:
                        if int(result[1]) == count:
                            return
                        break
                    time.sleep(.025)
                time.sleep(.04)
            raise RuntimeError(f'Missing notification count {count}: {log}')

        def permission():
            touch('Permission', 'permission-000-100-100-2-true')
            touch('Listen', 'listening')

        def verify():
            raw = trace()
            assert 'TurboModule PushNotificationManager: unavailable' not in raw
            assert re.findall(r'Stopped epoch=(\d+) pending=0 retainedEmitters=0', raw) == (
                ['1', '2', '3'] if mode == 'standalone' else ['1'])

        if mode == 'denied':
            before = server.count('RECEIVED_')
            touch('Permission', 'permission-000-000-000-1-true')
            touch('Keep', 'sent-Keep')
            listed(0)
            shot('denied', 0)
            assert server.count('RECEIVED_') == before
            print('Notifications: no implicit permission or service submission OK')
            return window, verify

        if mode == 'standalone':
            offset = server.mark()
            permission()
            for epoch in (2, 3):
                closed = server.count('CLOSED_Keep')
                send('Keep')
                listed(1)
                restart_surface(lib, conn, app, log, epoch)
                server.wait('CLOSED_Keep', closed + 1)
                listed(0)
                opened = server.count('CLOSED_Open')
                send('Open')
                server.wait('CLOSED_Open', opened + 1)
                listed(0)
                shot(f'reset-{epoch}', 0)
                touch('Listen', 'listening')
            closed = server.count('CLOSED_Open')
            send('Open')
            server.wait('CLOSED_Open', closed + 1)
            wait('opened', 1)
            shot('restart-opened', 1)
            markers = server.sequence(offset)
            (out/'notice-service.log').write_text(''.join(marker + '\n' for marker in markers))
            assert markers == ['NOTICE_RECEIVED_Keep', 'NOTICE_CLOSED_Keep', 'NOTICE_RECEIVED_Open', 'NOTICE_CLOSED_Open'] * 2 + (
                ['NOTICE_RECEIVED_Open', 'NOTICE_CLOSED_Open']), markers
            print('Notifications standalone AOT: launch authorization retained, old subscriptions removed, fresh action OK')
            return window, verify

        permission()
        if mode == 'fatal':
            closed = server.count('CLOSED_Keep')
            send('Keep')
            listed(1)
            before = server.count('RECEIVED_')
            click('Fatal')
            status = app.wait(timeout=6)
            lib.XCloseDisplay(conn)
            raw = log.read_text(errors='replace')
            assert status == 71 and 'RN host status=71' in raw and 'Detached callbacks=0 modules=0' in raw
            assert raw.count('RN exception fatal=1: Synthetic notification failure') == 1
            assert raw.count('Notice after fatal 000\n') == 1 and 'Notice state failed' not in raw
            assert 'noticePrivate7' not in raw and 'A <b>' not in raw
            server.wait('CLOSED_Keep', closed + 1)
            assert server.count('RECEIVED_') == before
            raise ExpectedFatal

        touch('Invalid', 'invalid-17-0-0')
        send('Open')
        wait('opened', 1)
        listed(0)
        shot('opened', 1)
        send('Dismiss')
        listed(0)
        touch('Unlisten', 'off')
        send('Open')
        listed(0)
        shot('unsubscribed', 1)
        touch('Listen', 'listening')
        closed = server.count('CLOSED_Keep')
        send('Keep')
        send('Keep')
        listed(2)
        touch('Cancel', 'cancelled-scheduled')
        listed(2)
        touch('Remove', 'removed')
        server.wait('CLOSED_Keep', closed + 1)
        listed(1)
        touch('Clear', 'clear')
        server.wait('CLOSED_Keep', closed + 2)
        listed(0)
        print('Notifications: permission, private service, action data, unsubscribe, dismiss and removal OK')
        send('Keep')
        listed(1)
        server.stop()
        listed(0)
        permission()
        touch('Keep', 'sent-Keep')
        listed(0)
        server.start()
        before = server.count('RECEIVED_Batch')
        ended = server.count('CLOSED_Batch')
        touch('Limit', 'limited')
        server.wait('RECEIVED_Batch', before + 16)
        listed(16)
        touch('Clear', 'clear')
        server.wait('CLOSED_Batch', ended + 16)
        listed(0)
        send('Keep')
        listed(1)
        removed = server.count('CLOSED_Keep')
        touch('Abandon', 'abandoned-000')
        server.wait('CLOSED_Keep', removed + 1)
        listed(0)
        permission()
        send('Keep')
        listed(1)
        shot('pending', 1)
        final = server.count('CLOSED_Keep')

        def closed_at_exit():
            verify()
            server.wait('CLOSED_Keep', final + 1)
            print('Notifications: service loss, recovery, 16-notice limit, consent withdrawal and active shutdown OK')
        return window, closed_at_exit
    return interact


if not __debug__:
    raise SystemExit('Notification checks require Python assertions')

with tempfile.TemporaryDirectory(prefix='unikit-notices-') as folder, tempfile.TemporaryDirectory(prefix='un.', dir='/tmp') as busdir:
    base = Path(folder)
    project = base/'app'
    project.mkdir()
    server = PrivateServer(Path(busdir))
    for key in ('DISPLAY', 'WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'DBUS_SESSION_BUS_ADDRESS', 'AT_SPI_BUS_ADDRESS'):
        os.environ.pop(key, None)
    os.environ.update(XDG_CACHE_HOME=str(base/'cache'), XDG_CONFIG_HOME=str(base/'config'), XDG_RUNTIME_DIR=busdir,
                      GSETTINGS_BACKEND='memory', FB_ALLOW_NOTIFICATIONS='1')
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(ROOT/'test/notifications/index.js', project/'index.js')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"Notices"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    address = 'unix:path=' + str(server.socket)
    bus = sp.Popen(['dbus-daemon', '--session', '--nofork', '--print-address=1', '--address=' + address],
                   stdout=sp.PIPE, text=True, env=dict(os.environ, HOME=folder))
    try:
        if bus.stdout.readline().strip().split(',')[0] != address or not server.socket.is_socket():
            raise RuntimeError('Missing private notification bus')
        os.environ['DBUS_SESSION_BUS_ADDRESS'] = address
        server.start()
        for mode in ('dev', 'aot'):
            smoke(mode, project, 'Notices', exercise(server, mode), options=['--allow-notifications'])
        smoke('run', project, 'Notices', exercise(server, 'denied'))
        smoke('standalone', project, 'Notices', exercise(server, 'standalone'), standalone_env={'FB_ALLOW_NOTIFICATIONS': '1'})
        try:
            smoke('run', project, 'Notices', exercise(server, 'fatal'), options=['--allow-notifications'])
        except ExpectedFatal:
            print('Notifications: fatal exit 71, new submission denied and accepted notice closed OK')
        else:
            raise RuntimeError('Missing fatal notification control')
    finally:
        server.stop()
        stop(bus)
