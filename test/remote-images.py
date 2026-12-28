import ctypes as c
from collections import Counter
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import subprocess as sp
import tempfile
from threading import Event, Thread
import time
from gi.repository import Gio, GLib
from smoke import ROOT, smoke


@contextmanager
def memory_bus():
    bus = Gio.TestDBus.new(Gio.TestDBusFlags.NONE)
    bus.up()
    try:
        os.environ.update(DBUS_SYSTEM_BUS_ADDRESS=bus.get_bus_address(), GIO_USE_MEMORY_MONITOR='dbus')
        flags = Gio.DBusConnectionFlags
        conn = Gio.DBusConnection.new_for_address_sync(bus.get_bus_address(), flags.AUTHENTICATION_CLIENT | flags.MESSAGE_BUS_CONNECTION)
        service = 'org.freedesktop.LowMemoryMonitor'
        try:
            result = conn.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                                    'RequestName', GLib.Variant('(su)', (service, 4)), None, Gio.DBusCallFlags.NONE, 2000)
            if result.unpack() != (1,):
                raise RuntimeError('No private memory monitor')
            yield lambda: conn.emit_signal(None, '/org/freedesktop/LowMemoryMonitor', service, 'LowMemoryWarning', GLib.Variant('(y)', (100,)))
        finally:
            conn.close_sync(None)
    finally:
        bus.down()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        name = self.path.split('?')[0][1:]
        requests[name] += 1
        self.send_response(302 if name == 'redirect' else 200)
        if name == 'redirect':
            self.send_header('Location', '/forbidden')
        mime = {'green': 'Image/PNG; fixture=1', 'blue': 'image/gif'}
        self.send_header('Content-Type', mime.get(name, 'image/png'))
        if name == 'large':
            self.send_header('Content-Length', str(16*1024*1024+1))
        self.end_headers()
        if name in closed:
            self.connection.settimeout(8)
            self.wfile.write(b'\x89PNG')
            try:
                if self.connection.recv(1) == b'':
                    closed[name].set()
            except ConnectionResetError:
                closed[name].set()
        elif name != 'large':
            self.wfile.write(payload.get(name, b'not an image'))


def exercise(out, lib, conn, env, app):
    def wait(tail, checks=0):
        deadline = time.monotonic()+9
        while app.poll() is None and time.monotonic() < deadline:
            trace = (out/'host.log').read_text(errors='replace')
            if 'privateMarker' in trace:
                raise RuntimeError('Remote URL in diagnostics')
            if f'presented 800x600 A Remote 30x20/error SLF/SLF/SEF/SEF/SEF/{tail} {checks}\n' in trace and all(requests[name] for name in closed):
                return
            time.sleep(.04)
        raise RuntimeError(f'Unexpected image lifecycle: {out}')
    wait('S/S')
    xt = c.CDLL('libXtst.so.6')
    def click():
        xt.XTestFakeMotionEvent(conn, -1, 60, 200, 0)
        for down in (1, 0):
            xt.XTestFakeButtonEvent(conn, 1, down, 0)
        lib.XSync(conn, 0)
    click()
    wait('SSLF/S')
    click()
    wait('SSLF/S', 1)
    if requests['green'] != 1 or requests['forbidden'] or not all(closed[n].wait(2) for n in ('slow', 'remove')):
        raise RuntimeError(f'Request deduplication, redirect or cancellation failed: {out}')
    warn()
    deadline = time.monotonic()+5
    while 'Memory warning: caches trimmed' not in (out/'host.log').read_text(errors='replace'):
        if time.monotonic() >= deadline:
            raise RuntimeError(f'Missing low memory warning: {out}')
        time.sleep(.04)
    click()
    wait('SSLF/S', 2)
    if requests['green'] != 2:
        raise RuntimeError(f'Cached size survived memory pressure: {out}')
    path = out/'remote.png'
    sp.run(['import', '-window', 'root', path], env=env, check=True, timeout=5)
    data = sp.check_output(['magick', path, '-depth', '8', 'rgb:-'], timeout=5)
    for i, color in enumerate(['00ff00', '00ff00', 'ff9900', 'ff9900', 'ff9900', '0000ff', 'ffffff']):
        start = (120*800 + 45 + i*90)*3
        if data[start:start+3].hex() != color:
            raise RuntimeError(f'Wrong image {i}: {path}')
    print('Remote image errors, cancellation, cache hit, pressure eviction, refetch and mounted pixels OK')


def denied(out, lib, conn, env, app):
    deadline = time.monotonic()+5
    while app.poll() is None and time.monotonic() < deadline:
        trace = (out/'host.log').read_text(errors='replace')
        if 'privateMarker' in trace or requests:
            raise RuntimeError('Cleartext request or URL diagnostics without opt-in')
        if 'A Remote error/error ' + '/'.join(['SEF']*7) in trace:
            print('Cleartext image and size queries denied by default OK')
            return
        time.sleep(.05)
    raise RuntimeError(f'Missing cleartext rejection events: {out}')


with tempfile.TemporaryDirectory(prefix='unikit-remote-') as tmp:
    project = Path(tmp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(ROOT/'test/remote-images/index.js', project/'index.js')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"Remote"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    payload = {name: sp.check_output(['magick', '-size', '30x20', 'xc:'+color, fmt+':-'])
               for name, color, fmt in [('green', 'lime', 'png'), ('blue', 'blue', 'gif')]}
    with memory_bus() as warn, ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
        (project/'base.js').write_text('export default '+json.dumps(f'http://127.0.0.1:{server.server_port}'))
        os.environ['UNIKIT_DESKTOP_IMAGE_LOOPBACK_PORT'] = str(server.server_port)
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            for mode in ('dev', 'aot'):
                closed = {name: Event() for name in ('slow', 'remove', 'pending-size')}
                requests = Counter()
                smoke(mode, str(project), 'Remote', exercise)
                if not closed['pending-size'].wait(2):
                    raise RuntimeError('In-flight getSize connection survived shutdown')
            del os.environ['UNIKIT_DESKTOP_IMAGE_LOOPBACK_PORT']
            requests = Counter()
            smoke('run', str(project), 'Remote', denied)
            if requests:
                raise RuntimeError('Unapproved cleartext HTTP transfer')
        finally:
            server.shutdown()
            thread.join()
