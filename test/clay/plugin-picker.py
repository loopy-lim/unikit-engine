import ctypes as c
import os
from pathlib import Path
import subprocess as sp
import sys
import time

import dbus
import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from smoke import close, virtual_display

package, tmp = map(Path, sys.argv[1:])
if not os.environ.get('DBUS_SESSION_BUS_ADDRESS', '').startswith('unix:path=/tmp/dbus-'):
    raise RuntimeError('Use a private dbus-run-session')
DBusGMainLoop(set_as_default=True)
bus = dbus.SessionBus()
owner = dbus.service.BusName('org.freedesktop.portal.Desktop', bus, do_not_queue=True)
photo = tmp/'sample.png'
sp.run(['magick', '-size', '64x32', 'xc:#358adc', photo], check=True)
link = tmp/'linked.png'
link.symlink_to(photo)


class Request(dbus.service.Object):
    @dbus.service.signal('org.freedesktop.portal.Request', signature='ua{sv}')
    def Response(self, code, results):
        pass


class Portal(dbus.service.Object):
    calls = 0

    @dbus.service.method('org.freedesktop.DBus.Properties', in_signature='ss', out_signature='v')
    def Get(self, interface, prop):
        return dbus.UInt32(4)

    @dbus.service.method('org.freedesktop.portal.FileChooser', in_signature='ssa{sv}', out_signature='o', sender_keyword='sender')
    def OpenFile(self, parent, title, options, sender=None):
        assert not options['multiple'] and not options['directory']
        path = '/org/freedesktop/portal/desktop/request/' + sender[1:].replace('.', '_') + '/' + options['handle_token']
        request = Request(bus, path)
        choice = [None, link.as_uri(), photo.as_uri().replace('file:', 'content:'), photo.as_uri()][self.calls]
        self.calls += 1
        GLib.idle_add(request.Response, 0 if choice else 1,
                      {'uris': dbus.Array([choice], signature='s')} if choice else {})
        return path


portal = Portal(bus, '/org/freedesktop/portal/desktop')
lib = c.CDLL('libX11.so.6')
lib.XOpenDisplay.restype = c.c_void_p
log = tmp/'picker.log'
with virtual_display(tmp) as display, log.open('w') as out:
    env = dict(os.environ, DISPLAY=display, UNIKIT_CLAY_LIBRARY=str(package/'clay-sdk/lib/liblynx.so'),
               UNIKIT_CLAY_ICU=str(package/'clay-sdk/data/icudtl.dat'))
    env.pop('WAYLAND_DISPLAY', None)
    env.pop('WAYLAND_SOCKET', None)
    conn = c.c_void_p(lib.XOpenDisplay(display.encode()))
    if not conn.value:
        raise RuntimeError('Cannot connect to Xvfb')
    app = sp.Popen([package/'unikit-fabric', 'PickerDemo', package, tmp/'picker-data/storage.sqlite'],
                   cwd=package, env=env, stdout=out, stderr=out)
    try:
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline and app.poll() is None:
            GLib.MainContext.default().iteration(False)
            if portal.calls == 4:
                pixel = sp.check_output(['import', '-window', 'root', '-crop', '1x1+30+20', '-depth', '8', 'rgb:-'], env=env, timeout=4)
                if pixel == bytes.fromhex('358adc'):
                    break
            if 'PICKER_FAILURE' in log.read_text():
                raise RuntimeError(log.read_text()[-1500:])
            time.sleep(.03)
        else:
            raise RuntimeError(f'Portal calls={portal.calls}: {log.read_text()[-1500:]}')
        close(lib, conn)
        if app.wait(timeout=10):
            raise RuntimeError(log.read_text()[-1500:])
    finally:
        if app.poll() is None:
            app.kill()
            app.wait()
        lib.XCloseDisplay(conn)
print('ImagePicker: private portal cancellation, link rejection, resized PNG pixel and shutdown passed')
