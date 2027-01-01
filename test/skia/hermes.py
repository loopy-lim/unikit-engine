import base64
import ctypes as c
from contextlib import contextmanager
import hashlib
import http.server
import json
import os
import re
import shutil
import signal
import subprocess as sp
import sys
import tempfile
import threading
import time
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from smoke import ROOT, close, focus_window, virtual_display

VISUAL = """
const {ActivityIndicator} = require('react-native');
function Visual() {
  const [wrapped, setWrapped] = React.useState(0);
  const [single, setSingle] = React.useState(0);
  React.useEffect(() => { if (wrapped && single) console.log(`TEXT_HEIGHT=${wrapped}/${single}`); }, [wrapped, single]);
  return <View style={{flex: 1, backgroundColor: '#202020'}}>
    <View style={{position: 'absolute', left: 20, top: 20, width: 160, height: 60, borderWidth: 4, borderColor: '#ff00ff', borderStyle: 'dashed', backgroundColor: '#101010'}} />
    <View style={{position: 'absolute', left: 220, top: 20, width: 160, height: 60, borderWidth: 4, borderColor: '#ff00ff', borderStyle: 'solid', backgroundColor: '#101010'}} />
    <View style={{position: 'absolute', left: 420, top: 30, width: 100, height: 60, backgroundColor: '#00ffff', boxShadow: '0 0 0 10px #ff0000'}} />
    <View style={{position: 'absolute', left: 560, top: 30, width: 100, height: 60, backgroundColor: '#ffffff', filter: 'brightness(0.5)'}} />
    <View style={{position: 'absolute', left: 20, top: 140, width: 100, height: 60, backgroundColor: '#000000', filter: 'blur(8px)'}}>
      <View style={{position: 'absolute', left: 50, top: 0, width: 50, height: 60, backgroundColor: '#ffffff'}} />
    </View>
    <ActivityIndicator size="large" color="#00ff00" style={{position: 'absolute', left: 160, top: 140}} />
    <ActivityIndicator size="large" color="#00ff00" animating={false} style={{position: 'absolute', left: 240, top: 140}} />
    <ScrollView style={{position: 'absolute', left: 320, top: 140, width: 100, height: 100, backgroundColor: '#ffffff'}}>
      <View style={{height: 300, backgroundColor: '#3366ff'}} />
    </ScrollView>
    <View style={{position: 'absolute', left: 460, top: 140, width: 80, height: 80, overflow: 'hidden', backgroundColor: '#0000ff'}}>
      <View style={{position: 'absolute', left: 5, top: 5, width: 70, height: 70, backgroundColor: '#ffff00', transform: [{rotate: '45deg'}]}} />
    </View>
    <Text style={{position: 'absolute', left: 580, top: 140, width: 120, fontSize: 20, lineHeight: 24, color: '#ffffff'}}
      onLayout={e => setWrapped(Math.round(e.nativeEvent.layout.height))}>one two three four five six seven eight</Text>
    <Text style={{position: 'absolute', left: 580, top: 320, width: 120, fontSize: 20, lineHeight: 24, color: '#ffffff'}}
      onLayout={e => setSingle(Math.round(e.nativeEvent.layout.height))}>one</Text>
    <View style={{position: 'absolute', left: 20, top: 320, width: 200, height: 100, backgroundColor: '#ffffff', boxShadow: '8px 8px 12px rgba(0,0,0,0.8)'}} />
    <View style={{position: 'absolute', left: 300, top: 320, width: 200, height: 100, backgroundColor: '#ffffff'}} />
  </View>;
}
AppRegistry.registerComponent('Visual', () => Visual);
"""
MODALS = """
(() => {
  const {Modal, Pressable, TextInput, View} = require('react-native');
  function Modals() {
    const [top, setTop] = React.useState(true);
    return <View style={{flex: 1, backgroundColor: '#202020'}}>
      <Modal visible transparent animationType="none" onRequestClose={() => {}}>
        <View style={{position: 'absolute', left: 40, top: 60, width: 300, height: 200, backgroundColor: '#3366ff'}}>
          <Pressable onPress={() => console.log('UNDER=pressed')}
            style={{position: 'absolute', left: 20, top: 20, width: 120, height: 60, backgroundColor: '#ffcc00'}} />
        </View>
      </Modal>
      <Modal visible={top} transparent animationType="none" onRequestClose={() => {}}>
        <View style={{position: 'absolute', left: 200, top: 140, width: 440, height: 260, backgroundColor: '#cc3366'}}>
          <Pressable onPress={() => { console.log('TOP=pressed'); setTop(false); }}
            style={{position: 'absolute', left: 20, top: 20, width: 120, height: 60, backgroundColor: '#00ff00'}} />
          <TextInput onChangeText={value => console.log('TOP_TYPED=' + value)}
            style={{position: 'absolute', left: 20, top: 120, width: 200, height: 50, backgroundColor: '#ffffff'}} />
        </View>
      </Modal>
    </View>;
  }
  AppRegistry.registerComponent('Modals', () => Modals);
})();
"""
SECURE = """
(() => {
  const {TextInput, View} = require('react-native');
  function Secure() {
    return <View style={{flex: 1, backgroundColor: '#202020'}}>
      <TextInput onChangeText={value => console.log('PLAIN=' + value)}
        style={{position: 'absolute', left: 20, top: 40, width: 300, height: 60, backgroundColor: '#ffffff'}} />
      <TextInput secureTextEntry onChangeText={value => console.log('SECRET=' + value)}
        style={{position: 'absolute', left: 20, top: 160, width: 300, height: 60, backgroundColor: '#ffffff'}} />
    </View>;
  }
  AppRegistry.registerComponent('Secure', () => Secure);
})();
"""
LICENSES = {f'{name}-LICENSE' for name in ['RN', 'HERMES', 'RUSTRA', 'REANIMATED', 'WORKLETS', 'SKIA']}
SAMPLE = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGM4Y9wBRAALQAMPYyzFFAAAAABJRU5ErkJggg==')


class Probe(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == '/image.png?pending':
            self.connection.settimeout(10)
            self.server.pending.set()
            if self.connection.recv(1) == b'':
                self.server.disconnected.set()
            return
        if self.path in ('/image.png', '/image.png?invalid'):
            self.server.images.append(self.path)
            self.send_response(200)
            self.send_header('Content-Type', 'image/png')
            self.send_header('Cache-Control', 'max-age=60')
            self.end_headers()
            self.wfile.write(self.server.png if self.path == '/image.png' else b'not a PNG')
            return
        self.send_response(200 if self.path == '/probe' else 404)
        self.send_header('Content-Type', 'text/plain')
        self.end_headers()
        self.wfile.write(b'from-rust')


@contextmanager
def input_method(tmp, display):
    if '--ime' not in sys.argv:
        yield {}
        return
    home = tmp/'ime'
    profile = home/'config/fcitx5/profile'
    profile.parent.mkdir(parents=True)
    profile.write_text('[Groups/0]\nName=Default\nDefault Layout=us\nDefaultIM=hangul\n\n[Groups/0/Items/0]\nName=keyboard-us\n\n[Groups/0/Items/1]\nName=hangul\n\n[GroupOrder]\n0=Default\n')
    (profile.parent/'conf').mkdir()
    (profile.parent/'conf/xim.conf').write_text('UseOnTheSpot=True\n')
    (home/'run').mkdir(mode=0o700)
    settings = dict(XMODIFIERS='@im=fcitx', LANG='C.UTF-8', LC_ALL='C.UTF-8')
    env = dict(os.environ, **settings, DISPLAY=display, HOME=str(home), XDG_RUNTIME_DIR=str(home/'run'),
               XDG_DATA_HOME=str(home/'data'), XDG_CONFIG_HOME=str(home/'config'), XDG_CACHE_HOME=str(home/'cache'))
    for var in ['WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'DBUS_SESSION_BUS_ADDRESS']:
        env.pop(var, None)
    ime = sp.Popen(['dbus-run-session', '--', 'fcitx5', '--disable', 'all', '--enable', 'xcb,xim,keyboard,hangul,dbus'],
                   env=env, start_new_session=True)
    try:
        yield settings
    finally:
        if ime.poll() is None:
            os.killpg(ime.pid, signal.SIGTERM)
            ime.wait(timeout=5)


def package_app(tmp, port, https, env):
    project = tmp/'app'
    project.mkdir()
    for file in ['package.json', 'bun.lock']:
        shutil.copy(ROOT/'test/lists'/file, project)
    (project/'sample.png').write_bytes(SAMPLE)
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True)
    (project/'stripe.png').write_bytes(base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAoAAABkCAIAAAAwrjbAAAAAKklEQVR4nO3OsQkAAAgEsd9/ad3AUkQC16W5VDI0GcYY4z98eg5jjPEON3bc5EZUaSXjAAAAAElFTkSuQmCC'))
    shutil.copy(ROOT/'test/reanimated/babel.config.js', project)
    remote = 'https://raw.githubusercontent.com/github/explore/main/topics/react/react.png' if https else ''
    source = (ROOT/'test/clay/hermes-app.js').read_text()
    (project/'index.js').write_text(source.replace('TEST_PORT', str(port)).replace('TEST_HTTPS', remote) + VISUAL + MODALS + SECURE)
    package = tmp/'package'
    cli = ['node', str(ROOT/'bin/unikit-engine.mjs')]
    args = [str(project), '--app', 'Counter']
    sp.run([*cli, 'package', *args, '--id', 'dev.unikit.hermes', '--output', str(package)], check=True, env=env)
    doctor = json.loads(sp.check_output([*cli, 'doctor', *args], env=env))
    assert doctor['engine'] == doctor['renderer'] == 'skia' and doctor['runtime'] == 'hermes-fabric' and doctor['bridge'] == 'rustra', doctor
    assert doctor['desktopFabric'] is True and doctor['host'] == str(ROOT/'runtime/rust/target/debug/unikit-skia'), doctor
    adapters = {dep['name']: dep['adapter'] for dep in doctor['nativePackages']}
    assert adapters['react-native-reanimated'] == 'ReanimatedModule' and adapters['react-native-worklets'] == 'WorkletsModule'
    return project, package


def check_package(tmp, package, project, env):
    for name in ['unikit-skia', 'start', 'runtime.json', 'app.bundle.js', 'init.js', 'assets/sample.png', 'assets/stripe.png']:
        assert (package/name).is_file(), name
    assert {path.name for path in package.iterdir() if path.name.endswith('-LICENSE')} == LICENSES
    for name in ['clay-sdk', 'unikit-fabric', 'unikit-hermes', 'unikit-clay', 'unikit-engine', 'node', 'src']:
        assert not (package/name).exists(), name
    info = json.loads((package/'runtime.json').read_text())
    assert info['engine'] == 'skia' and info['runtime'] == 'hermes-fabric' and info['app'] == 'Counter' and info['packaging'] is True, info
    assert sorted(info['files']) == sorted(path.relative_to(package).as_posix() for path in package.rglob('*')
                                           if path.is_file() and path.name != 'runtime.json'), info
    release = ROOT/'runtime/rust/target/release/unikit-skia'
    assert hashlib.sha256((package/'unikit-skia').read_bytes()).digest() == hashlib.sha256(release.read_bytes()).digest()
    assert "exec ./unikit-skia 'Counter' " in (package/'start').read_text()
    package = shutil.copytree(package, tmp/'Moved app')
    shutil.rmtree(tmp/'package', ignore_errors=True)
    if project:
        mismatch = sp.run(['node', str(ROOT/'bin/unikit-engine.mjs'), 'run', str(project), '--app', 'Counter', '--engine', 'rust',
                           '--output', str(package)], capture_output=True, env=env, timeout=10)
        assert mismatch.returncode and b'Incompatible rendering engine' in mismatch.stderr, mismatch.stderr
    return package


def leaked(package):
    target = os.path.realpath(package/'unikit-skia')
    found = []
    for pid in os.listdir('/proc'):
        if not pid.isdecimal():
            continue
        try:
            if os.readlink(f'/proc/{pid}/exe') == target:
                found.append(pid)
        except OSError:
            continue
    return found


def exercise(tmp, display, server, ime, project, package):
    port = server.server_port
    server.images = []
    env = dict(os.environ, DISPLAY=display, XDG_DATA_HOME=str(tmp/'data'), XDG_CACHE_HOME=str(tmp/'cache'),
               UNIKIT_DESKTOP_IMAGE_LOOPBACK_PORT=str(port), UNIKIT_DESKTOP_XHR_LOOPBACK_PORT=str(port))
    env.update(ime)
    env.pop('WAYLAND_DISPLAY', None)
    env.pop('WAYLAND_SOCKET', None)
    lib, xt = c.CDLL('libX11.so.6'), c.CDLL('libXtst.so.6')
    lib.XOpenDisplay.restype = lib.XGetImage.restype = c.c_void_p
    lib.XDefaultRootWindow.restype = lib.XGetPixel.restype = c.c_ulong
    conn = c.c_void_p(lib.XOpenDisplay(display.encode()))
    root = c.c_ulong(lib.XDefaultRootWindow(conn))

    def pixel(x, y):
        image = c.c_void_p(lib.XGetImage(conn, root, x, y, 1, 1, c.c_ulong(-1), 2))
        assert image.value
        color = lib.XGetPixel(image, 0, 0)
        lib.XDestroyImage(image)
        return color

    def button(x, y, number=1):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        focus_window(lib, conn)
        for down in [1, 0]:
            xt.XTestFakeButtonEvent(conn, number, down, 0)
        lib.XSync(conn, 0)

    def key(char, ctrl=False, shift=False):
        control = lib.XKeysymToKeycode(conn, 0xffe3)
        if shift:
            xt.XTestFakeKeyEvent(conn, lib.XKeysymToKeycode(conn, 0xffe1), 1, 0)
        if ctrl:
            xt.XTestFakeKeyEvent(conn, control, 1, 0)
        for down in [1, 0]:
            xt.XTestFakeKeyEvent(conn, lib.XKeysymToKeycode(conn, ord(char) if isinstance(char, str) else char), down, 0)
        if shift:
            xt.XTestFakeKeyEvent(conn, lib.XKeysymToKeycode(conn, 0xffe1), 0, 0)
        if ctrl:
            xt.XTestFakeKeyEvent(conn, control, 0, 0)
        lib.XSync(conn, 0)

    log = tmp/'host.log'
    commands = [[package/'start']]
    commands.append(['node', str(ROOT/'bin/unikit-engine.mjs'), 'run', str(project), '--app', 'Counter', '--output', str(package)]
                    if project else [package/'start'])
    for launch, command in enumerate(commands):
        with log.open('w') as out:
            app = sp.Popen(command, env=env, cwd=tmp, stderr=out, stdout=out)
            try:
                wait(app, log, lambda: pixel(200, 65) == (0x00aa55 if launch else 0xcc2244), 'initial or restored color')
                wait(app, log, lambda: 'XHR=from-rust' in log.read_text() and 'FETCH=from-rust' in log.read_text(), 'Rust XHR and fetch')
                if not launch:
                    assert pixel(401, 65) == 0x112233 and pixel(220, 260) == 0xffcc00
                    assert pixel(140, 190) == 0xed7a36 and 'CLIP=c' in log.read_text() and 'RNC=c' in log.read_text()
                    wait(app, log, lambda: pixel(760, 40) == 0xcc3388 and 'SIZE=2x1' in log.read_text() and 'IMAGE_READY' in log.read_text(), 'bundled PNG')
                    button(180, 60)
                    wait(app, log, lambda: any(pixel(x, 190) == 0xed7a36 for x in range(200, 321, 30)), 'Reanimated intermediate frame')
                    wait(app, log, lambda: pixel(380, 190) == 0xed7a36 and 'WORKLET_FINISHED' in log.read_text(), 'Worklet to RN')
                    wait(app, log, lambda: pixel(200, 65) == 0x00aa55 and 'SAVED' in log.read_text(), 'Pressable and storage')
                    events = ['REMOTE_SIZE=2x1', 'CACHED_WIDTH=2', 'REMOTE_END', 'REMOTE_ERROR', 'ERROR_END']
                    wait(app, log, lambda: pixel(600, 280) == 0xcc3388 and all(event in log.read_text() for event in events), 'remote image')
                    assert sorted(server.images) == ['/image.png', '/image.png?invalid'], server.images
                    if b'raw.githubusercontent.com' in (package/'app.bundle.js').read_bytes():
                        wait(app, log, lambda: pixel(628, 388) in (0x61dafb, 0x61dbfb) and 'HTTPS=288x288' in log.read_text(), 'HTTPS image')
                    wait(app, log, lambda: 60 < pixel(25, 200) >> 16 < 110, 'RN native opacity')
                    button(530, 195)
                    key('x')
                    wait(app, log, lambda: 'EDIT=' in log.read_text(), 'selection input')
                    sample = [hex(pixel(720, y)) for y in [170, 190, 220]]
                    edits = [line for line in log.read_text().splitlines() if line.startswith(('KEY=', 'EDIT='))]
                    assert (edits, sample) == (['KEY=x', 'EDIT=axbc'], ['0x112233', '0xff', '0xff']), (edits, sample)
                    key(0xff08)
                    key(0xff0d)
                    wait(app, log, lambda: 'KEY=Enter' in log.read_text(), 'return key')
                    assert [line for line in log.read_text().splitlines() if line.startswith('KEY=')] == ['KEY=x', 'KEY=Backspace', 'KEY=Enter']
                    button(645, 195)
                    key('a')
                    wait(app, log, lambda: pixel(690, 215) == 0x357a46, 'controlled input formatting')
                    key('b')
                    wait(app, log, lambda: 'FORMATTED=🟢ab' in log.read_text(), 'UTF-16 caret after formatting')
                    button(690, 40)
                    key('a', True)
                    key('c', True)
                    key('x', True)
                    button(60, 125)
                    key('a')
                    key('b')
                    key('v', True)
                    wait(app, log, lambda: pixel(200, 120) == 0x44bbcc, 'controlled TextInput and paste')
                    key('a', True)
                    key('x', True)
                    wait(app, log, lambda: pixel(200, 120) == 0xffffff, 'select and cut')
                    key('v', True)
                    wait(app, log, lambda: pixel(200, 120) == 0x44bbcc, 'cut text restored')
                    key(0xff51, shift=True)
                    key('c', True)
                    key(0xffff)
                    wait(app, log, lambda: pixel(200, 120) == 0xffffff, 'delete selected character')
                    key('v', True)
                    wait(app, log, lambda: pixel(200, 120) == 0x44bbcc, 'copy selected character')
                    if ime:
                        key('a', True)
                        key(0xff08)
                        wait(app, log, lambda: pixel(200, 120) == 0xffffff, 'clear input')
                        key(' ', True)
                        time.sleep(.25)
                        for char in 'gks':
                            key(char)
                        wait(app, log, lambda: any(pixel(x, y) != 0xffffff for y in range(101, 159, 2) for x in range(1, 20, 2)), 'visible preedit')
                        assert log.read_text().split('TYPED=')[-1].splitlines()[0] == ''
                        for char in 'rmf':
                            key(char)
                        key(' ', True)
                        wait(app, log, lambda: pixel(200, 120) == 0x008877, 'Fcitx5 한글 commit')
                        key('a', True)
                        for char in 'abc':
                            key(char)
                        wait(app, log, lambda: pixel(200, 120) == 0x44bbcc, 'replace Hangul selection')
                    wait(app, log, lambda: pixel(660, 525) == 0x996633, 'nested scroll initial position')
                    button(660, 490, 5)
                    wait(app, log, lambda: pixel(660, 525) == 0x338855 and 'INNER=10' in log.read_text() and
                         'OUTER=' in log.read_text(), 'nested wheel remainder')
                    button(80, 380, 5)
                    button(80, 380, 5)
                    wait(app, log, lambda: pixel(220, 260) == 0x2255aa, 'ScrollView wheel')
                    assert pixel(200, 120) == 0x44bbcc and pixel(200, 200) == 0x112233
                    button(620, 70)
                    wait(app, log, lambda: pixel(220, 260) == 0xffcc00, 'RN scrollTo command')
                    button(480, 70)
                    wait(app, log, lambda: pixel(220, 260) == 0x2255aa and pixel(220, 560) == 0x2255aa, 'animated scroll intermediate')
                    wait(app, log, lambda: pixel(220, 560) == 0x339955, 'RN scrollToEnd command')
                    key('r', True)
                    wait(app, log, lambda: log.read_text().count('XHR=from-rust') == 2 and log.read_text().count('FETCH=from-rust') == 2 and
                         pixel(200, 65) == 0x00aa55, 'Ctrl+R live reload restored the app and its saved state')
                    button(60, 125)
                    key('z')
                    wait(app, log, lambda: 'TYPED=z' in log.read_text(), 'reloaded app responds to input')
                else:
                    button(180, 60)
                    wait(app, log, server.pending.is_set, 'image download started')
                    wait(app, log, lambda: pixel(140, 190) != 0xed7a36 and 'WORKLET_FINISHED' not in log.read_text(), 'close while animating')
                    assert not server.disconnected.is_set()
                close(lib, conn)
                assert app.wait(timeout=6) == 0, log.read_text()
                assert not leaked(package), 'unikit-skia still running after exit'
                if launch:
                    assert server.disconnected.wait(2), 'image connection still open after exit'
            finally:
                if app.poll() is None:
                    app.kill()
                    app.wait()
    lib.XCloseDisplay(conn)


def visuals(tmp, display, package, env):
    env = dict(env, XDG_DATA_HOME=str(tmp/'visual-data'))
    lib = c.CDLL('libX11.so.6')
    lib.XOpenDisplay.restype = lib.XGetImage.restype = c.c_void_p
    lib.XDefaultRootWindow.restype = lib.XGetPixel.restype = c.c_ulong
    conn = c.c_void_p(lib.XOpenDisplay(display.encode()))
    root = c.c_ulong(lib.XDefaultRootWindow(conn))
    log = tmp/'visual.log'

    def pixel(x, y):
        image = c.c_void_p(lib.XGetImage(conn, root, x, y, 1, 1, c.c_ulong(-1), 2))
        color = lib.XGetPixel(image, 0, 0)
        lib.XDestroyImage(image)
        return color

    def green(area):
        x0, y0, x1, y1 = area
        return {(x, y) for x in range(x0, x1) for y in range(y0, y1) if pixel(x, y) == 0x00ff00}

    try:
        with log.open('w') as out:
            app = sp.Popen([package/'unikit-skia', 'Visual', package, tmp/'visual.sqlite'], env=env, cwd=tmp, stderr=out, stdout=out)
            try:
                deadline = time.monotonic() + 12
                while time.monotonic() < deadline and app.poll() is None and not (
                        'TEXT_HEIGHT=' in log.read_text() and pixel(500, 180) == 0xffff00):
                    time.sleep(.025)
                assert app.poll() is None, log.read_text()
                heights = re.search(r'TEXT_HEIGHT=(\d+)/(\d+)', log.read_text())
                assert heights and int(heights[2]) == 24 and int(heights[1]) % 24 == 0 and int(heights[1]) >= 72, log.read_text()
                dashed = [pixel(x, 22) for x in range(22, 179)]
                assert dashed.count(0xff00ff) > 40 and dashed.count(0x101010) > 40, 'dashed border'
                assert all(pixel(x, 22) == 0xff00ff for x in range(222, 379)), 'solid border'
                assert pixel(415, 60) == pixel(419, 60) == pixel(470, 96) == 0xff0000, 'boxShadow spread'
                assert pixel(421, 60) == pixel(430, 60) == 0xffff and pixel(405, 60) == 0x202020 and pixel(470, 105) == 0x202020, 'boxShadow bounds'
                assert pixel(226, 380) < 0x1c1c1c and pixel(506, 380) == 0x202020, 'boxShadow blur'
                assert pixel(28, 328) == 0xffffff and pixel(510, 328) == 0x202020, 'shadow box fill'
                assert pixel(565, 60) == pixel(610, 60) == 0x808080, 'filter brightness'
                assert pixel(60, 170) & 255 < 0x40 and 0x60 < pixel(70, 170) & 255 < 0xa0 and pixel(80, 170) & 255 > 0xc0, 'filter blur'
                assert pixel(25, 210) == 0x202020, 'filter blur bounds'
                frames = [green((160, 140, 200, 180))]
                time.sleep(.2)
                frames.append(green((160, 140, 200, 180)))
                assert len(frames[0]) > 20 and len(frames[1]) > 20 and frames[0] != frames[1], 'ActivityIndicator animation'
                assert not green((240, 140, 280, 180)), 'idle ActivityIndicator'
                assert pixel(416, 150) == 0x172f77 and pixel(416, 180) == 0x3366ff and pixel(400, 150) == 0x3366ff, 'ScrollView scrollbar'
                assert pixel(500, 180) == 0xffff00 and pixel(500, 142) == 0xffff00 and pixel(462, 142) == 0xff, 'rotated child'
                assert all(pixel(x, y) == 0x202020 for x, y in [(500, 136), (450, 180), (550, 180), (500, 224)]), 'overflow clip'
                assert any(pixel(x, y) == 0xffffff for x in range(580, 700) for y in range(144, 160)), 'wrapped text first line'
                assert any(pixel(x, y) == 0xffffff for x in range(580, 700) for y in range(216, 232)), 'wrapped text fourth line'
                assert not any(pixel(x, y) == 0xffffff for x in range(580, 700) for y in range(240, 320)), 'wrapped text bounds'
                close(lib, conn)
                assert app.wait(timeout=6) == 0, log.read_text()
                assert not leaked(package), 'unikit-skia still running after exit'
            finally:
                if app.poll() is None:
                    app.kill()
                    app.wait()
    finally:
        lib.XCloseDisplay(conn)


def wait(app, log, predicate, name):
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline and app.poll() is None:
        if predicate():
            return
        time.sleep(.025)
    raise RuntimeError(f'{name}: {log.read_text()}')


@contextmanager
def application(command, env, cwd, log):
    with log.open('w') as out:
        app = sp.Popen(command, env=env, cwd=cwd, stderr=out, stdout=out)
        try:
            yield app
        finally:
            if app.poll() is None:
                app.kill()
                app.wait()


@contextmanager
def x11(display):
    lib, xt = c.CDLL('libX11.so.6'), c.CDLL('libXtst.so.6')
    lib.XOpenDisplay.restype = lib.XGetImage.restype = c.c_void_p
    lib.XDefaultRootWindow.restype = lib.XGetPixel.restype = c.c_ulong
    conn = c.c_void_p(lib.XOpenDisplay(display.encode()))
    root = c.c_ulong(lib.XDefaultRootWindow(conn))

    def pixel(x, y):
        image = c.c_void_p(lib.XGetImage(conn, root, x, y, 1, 1, c.c_ulong(-1), 2))
        color = lib.XGetPixel(image, 0, 0)
        lib.XDestroyImage(image)
        return color

    def button(x, y):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        focus_window(lib, conn)
        for down in [1, 0]:
            xt.XTestFakeButtonEvent(conn, 1, down, 0)
        lib.XSync(conn, 0)

    def key(char, ctrl=False, shift=False):
        if shift:
            xt.XTestFakeKeyEvent(conn, lib.XKeysymToKeycode(conn, 0xffe1), 1, 0)
        if ctrl:
            xt.XTestFakeKeyEvent(conn, lib.XKeysymToKeycode(conn, 0xffe3), 1, 0)
        for down in [1, 0]:
            xt.XTestFakeKeyEvent(conn, lib.XKeysymToKeycode(conn, char if isinstance(char, int) else ord(char)), down, 0)
        if ctrl:
            xt.XTestFakeKeyEvent(conn, lib.XKeysymToKeycode(conn, 0xffe3), 0, 0)
        if shift:
            xt.XTestFakeKeyEvent(conn, lib.XKeysymToKeycode(conn, 0xffe1), 0, 0)
        lib.XSync(conn, 0)

    try:
        yield SimpleNamespace(pixel=pixel, button=button, key=key, close=lambda: close(lib, conn))
    finally:
        lib.XCloseDisplay(conn)


def modals(tmp, display, package, env):
    env = dict(env, XDG_DATA_HOME=str(tmp/'modal-data'))
    log = tmp/'modal.log'
    with x11(display) as x, application([package/'unikit-skia', 'Modals', package, tmp/'modals.sqlite'], env, tmp, log) as app:
        wait(app, log, lambda: x.pixel(100, 230) == 0x3366ff and x.pixel(600, 380) == 0xcc3366, 'sibling modals rendered')
        assert x.pixel(300, 250) == 0xcc3366, 'the second sibling modal is not on top where the modals overlap'
        assert x.pixel(280, 190) == 0x00ff00 and x.pixel(120, 110) == 0xffcc00, 'modal buttons'
        x.button(320, 285)
        x.key('h')
        x.key('i')
        wait(app, log, lambda: 'TOP_TYPED=hi' in log.read_text(), 'topmost modal received keyboard focus')
        x.button(280, 190)
        wait(app, log, lambda: 'TOP=pressed' in log.read_text(), 'topmost modal received the click')
        wait(app, log, lambda: x.pixel(300, 250) == 0x3366ff, 'dismissed modal uncovered the lower sibling')
        x.button(120, 110)
        wait(app, log, lambda: 'UNDER=pressed' in log.read_text(), 'remaining modal received the click')
        x.close()
        assert app.wait(timeout=6) == 0, log.read_text()
        assert not leaked(package), 'unikit-skia still running after exit'


def secure_ime(tmp, display, package, env, ime):
    env = dict(env, XDG_DATA_HOME=str(tmp/'secure-data'), **ime)
    log = tmp/'secure.log'
    with x11(display) as x, application([package/'unikit-skia', 'Secure', package, tmp/'secure.sqlite'], env, tmp, log) as app:
        def blank():
            return all(x.pixel(px, py) == 0xffffff for px in range(40, 320, 8) for py in range(161, 220, 4))

        def hangul():
            x.key(' ', True)
            time.sleep(.25)
            for char in 'gksrmf':
                x.key(char)
            x.key(' ', True)

        wait(app, log, lambda: x.pixel(150, 70) == 0xffffff and blank(), 'secure app rendered')
        x.button(150, 70)
        time.sleep(.3)
        hangul()
        wait(app, log, lambda: 'PLAIN=한글' in log.read_text(), 'Hangul commit into the plain field')
        x.button(150, 190)
        time.sleep(.3)
        hangul()
        time.sleep(.5)
        assert 'SECRET=' not in log.read_text() and blank(), 'Hangul composition leaked into the secure field'
        x.button(150, 70)
        time.sleep(.3)
        x.key('a', True)
        x.key(0xff08)
        hangul()
        wait(app, log, lambda: log.read_text().count('PLAIN=한글') == 2, 'Hangul commit into the plain field after the secure field')
        x.close()
        assert app.wait(timeout=6) == 0, log.read_text()
        assert not leaked(package), 'unikit-skia still running after exit'


def main():
    tmp = Path(tempfile.mkdtemp(prefix='unikit-skia-hermes-'))
    print(tmp, flush=True)
    env = dict(os.environ)
    env.pop('WAYLAND_DISPLAY', None)
    env.pop('WAYLAND_SOCKET', None)
    project = None
    prebuilt = next((arg for arg in sys.argv[1:] if not arg.startswith('--')), None)
    if prebuilt:
        package = Path(prebuilt).resolve()
        bundle = (package/'app.bundle.js').read_bytes()
        assert b"registerComponent('Modals'" in bundle and b"registerComponent('Secure'" in bundle, 'prebuilt package predates the stacked modal and secure IME checks'
        port = int(re.search(rb'127\.0\.0\.1:(\d+)/probe', bundle)[1])
    else:
        port = 0
    server = http.server.ThreadingHTTPServer(('127.0.0.1', port), Probe)
    server.pending = threading.Event()
    server.disconnected = threading.Event()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        if port == 0:
            project, package = package_app(tmp, server.server_port, '--https' in sys.argv, env)
        server.png = (package/'assets/sample.png').read_bytes()
        with virtual_display(tmp) as display, input_method(tmp, display) as ime:
            package = check_package(tmp, package, project, dict(env, DISPLAY=display))
            exercise(tmp, display, server, ime, project, package)
            visuals(tmp, display, package, dict(env, DISPLAY=display))
            modals(tmp, display, package, dict(env, DISPLAY=display))
            if ime:
                secure_ime(tmp, display, package, dict(env, DISPLAY=display), ime)
    finally:
        server.shutdown()
        shutil.rmtree(tmp, ignore_errors=True)
    print('Linux RN + Hermes + Rustra on Skia: default engine, package layout, Fabric/Yoga pixels, PNG, pointer, keyboard, IME commit, '
          'clipboard, animated scroll, RN Animated, Reanimated, Worklets, HTTP, persisted state and Ctrl+R live reload passed')
    print('Skia visuals: dashed border, boxShadow spread and blur, filter brightness and blur, ActivityIndicator, ScrollView scrollbar, '
          'overflow with rotated child and wrapped text height passed')
    print('Stacked sibling modals: both rendered, topmost on top, topmost click and focus, lower sibling interactive after dismissal passed')
    if '--ime' in sys.argv:
        print('Fcitx5 Hangul preedit and commit, secure-field gating and plain-field recovery passed')
    if '--https' in sys.argv:
        print('External HTTPS image dimensions and pixels passed')


main()
