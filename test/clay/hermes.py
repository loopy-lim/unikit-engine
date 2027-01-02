import base64
import ctypes as c
from contextlib import contextmanager
import hashlib
import http.server
import json
import os
import select
from pathlib import Path
import shutil
import signal
import subprocess as sp
import sys
import tempfile
import threading
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from smoke import ROOT, close, focus_window, virtual_display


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

    def do_POST(self):
        length = int(self.headers.get('Content-Length', '0'))
        body = self.rfile.read(length)
        ok = (self.path == '/image-request' and self.headers.get('X-Image-Token') == 'ok'
              and body == b'payload')
        self.server.images.append('/image-request:ok' if ok else '/image-request:bad')
        self.send_response(200 if ok else 404)
        if ok:
            self.send_header('Content-Type', 'image/png')
            self.end_headers()
            self.wfile.write(self.server.png)
        else:
            self.end_headers()


def check_worker(package, env):
    child = sp.Popen([package/'unikit-hermes', 'Counter', package, package/'test.sqlite'], env=env,
                     stdin=sp.PIPE, stdout=sp.PIPE, stderr=sp.PIPE, text=True)
    messages = [dict(type='size', width=800, height=600, scale=1, dark=False),
                dict(type='pointer', phase='down', x=10, y=130), dict(type='pointer', phase='up', x=10, y=130),
                dict(type='ime', text='서울🚆👍🏽é👨‍👩‍👧'), *[dict(type='key', key='Backspace', text='')] * 4,
                dict(type='wheel', x=660, y=490, dx=0, dy=32),
                dict(type='wheel', x=660, y=490, dx=0, dy=-6),
                dict(type='wheel', x=20, y=350, dx=0, dy=90), dict(type='size', width=600, height=450, scale=1, dark=False)]
    output, errors = child.communicate(''.join(json.dumps(m) + '\n' for m in messages), timeout=15)
    assert child.returncode == 0, errors
    assert 'INNER=10' in errors and 'OUTER=22' in errors, errors
    assert 'INNER=0' in errors and 'OUTER=18' in errors, errors
    assert 'secret-token' not in output and '•' in output
    commits = [json.loads(line) for line in output.splitlines()]
    assert all(m['type'] in ('commit', 'keyboard') for m in commits)
    tree = json.dumps(commits[-1]['tree'], ensure_ascii=False)
    assert 'Typed 서울"' in tree and 'Scroll 90' in tree and 'width:300px;height:100px' in tree, tree


def check_invalid_slots(package, env):
    with tempfile.TemporaryDirectory(dir=package.parent) as tmp:
        folder = Path(tmp)
        for name in ['start', 'unikit-fabric']:
            shutil.copy(package/name, folder)
        (folder/'clay-sdk').symlink_to(package/'clay-sdk')
        worker = folder/'unikit-hermes'
        view = dict(kind='view', attrs={}, style='', children=[])
        asset = dict(view, asset='sample.png', bounds=[20, 20, 0, 0, 20, 20], resize=2, scale=1)
        for initial, tree, patch, error in [
            ([], [None], True, b'Invalid Clay node or slot reference'),
            ([view], [None], False, b'Invalid Clay node or slot reference'),
            ([view], [dict(view, children=[asset])], True, b'Images require a full Clay scene'),
        ]:
            first = json.dumps(dict(type='commit', tree=initial))
            invalid = json.dumps(dict(type='commit', patch=patch, tree=tree))
            for gap in ['', 'sleep .3']:
                worker.write_text(f"#!/bin/sh\nread size\necho '{first}'\n{gap}\necho '{invalid}'\nsleep .1\n")
                worker.chmod(0o700)
                run = sp.run([folder/'start'], env=env, capture_output=True, timeout=5)
                assert run.returncode == 1 and error in run.stderr, run.stderr


def check_patches(package, env):
    child = sp.Popen([package/'unikit-hermes', 'Counter', package, package/'patches.sqlite'], env=env,
                     stdin=sp.PIPE, stdout=sp.PIPE, bufsize=0)
    pending = bytearray()

    def exchange(messages, expected):
        child.stdin.write(b''.join(json.dumps(m).encode() + b'\n' for m in messages))
        deadline = time.monotonic() + 5
        while True:
            while b'\n' not in pending:
                assert select.select([child.stdout], [], [], max(0, deadline - time.monotonic()))[0], expected
                data = os.read(child.stdout.fileno(), 65536)
                assert data, child.poll()
                pending.extend(data)
            line, _, rest = pending.partition(b'\n')
            pending[:] = rest
            message = json.loads(line)
            if message['type'] == 'commit' and expected in line:
                return message, len(line)

    try:
        size = dict(type='size', width=800, height=600, scale=1, dark=False, patches=True)
        full, before = exchange([size], b'Hermes ')
        assert not full['patch']
        delta, after = exchange([dict(type='pointer', phase=phase, x=10, y=130) for phase in ['down', 'up']] +
                                [dict(type='ime', text='patch-test')], b'Typed patch-test')
        assert delta['patch'] and after < before, (after, before)
        resized, _ = exchange([dict(size, width=600)], b'width:300px;height:100px')
        assert not resized['patch'] and 'Typed patch-test' in json.dumps(resized)
    finally:
        child.stdin.close()
        assert child.wait(timeout=5) == 0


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


def exercise(tmp, display, server, ime):
    port = server.server_port
    server.images = []
    env = dict(os.environ, DISPLAY=display, XDG_DATA_HOME=str(tmp/'data'), XDG_CACHE_HOME=str(tmp/'cache'),
               UNIKIT_DESKTOP_XHR_LOOPBACK_PORT=str(port))
    env.update(ime)
    env.pop('WAYLAND_DISPLAY', None)
    env.pop('WAYLAND_SOCKET', None)
    project = tmp/'app'
    project.mkdir()
    for file in ['package.json', 'bun.lock']:
        shutil.copy(ROOT/'test/lists'/file, project)
    (project/'sample.png').write_bytes(base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGM4Y9wBRAALQAMPYyzFFAAAAABJRU5ErkJggg=='))
    server.png = (project/'sample.png').read_bytes()
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True)
    (project/'stripe.png').write_bytes(base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAoAAABkCAIAAAAwrjbAAAAAKklEQVR4nO3OsQkAAAgEsd9/ad3AUkQC16W5VDI0GcYY4z98eg5jjPEON3bc5EZUaSXjAAAAAElFTkSuQmCC'))
    shutil.copy(ROOT/'test/reanimated/babel.config.js', project)
    https = 'https://raw.githubusercontent.com/github/explore/main/topics/react/react.png' if '--https' in sys.argv else ''
    source = (ROOT/'test/clay/hermes-app.js').read_text()
    (project/'index.js').write_text(source.replace('TEST_PORT', str(port)).replace('TEST_HTTPS', https))
    package = tmp/'package'
    cli = ['node', ROOT/'bin/unikit-engine.mjs']
    args = [project, '--engine', 'clay']
    sp.run([*cli, 'package', *args, '--id', 'dev.unikit.hermes', '--output', package], check=True, env=env)
    doctor = json.loads(sp.check_output([*cli, 'doctor', *args], env=env))
    assert doctor['runtime'] == 'hermes-fabric' and doctor['bridge'] == 'rustra'
    adapters = {dep['name']: dep['adapter'] for dep in doctor['nativePackages']}
    assert adapters['react-native-reanimated'] == 'ReanimatedModule' and adapters['react-native-worklets'] == 'WorkletsModule'
    package = package.rename(tmp/'Moved app')
    assert all((package/f'{name}-LICENSE').is_file() for name in ['REANIMATED', 'WORKLETS'])
    assert not (package/'node').exists() and not (package/'unikit-clay').exists()
    mismatch = sp.run([*cli, 'run', *args, '--standalone', '--output', package], capture_output=True, env=env, timeout=10)
    assert mismatch.returncode and b'Incompatible rendering engine' in mismatch.stderr
    release = ROOT/'runtime/rust/target/release/unikit-fabric'
    assert hashlib.sha256((package/'unikit-fabric').read_bytes()).digest() == hashlib.sha256(release.read_bytes()).digest()
    check_worker(package, env)
    check_patches(package, env)
    check_invalid_slots(package, env)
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
    for launch, command in enumerate([[package/'start'], [*cli, 'run', *args, '--output', package]]):
        with log.open('w') as out:
            app = sp.Popen(command, env=env, cwd=tmp, stderr=out, stdout=out)
            try:
                def wait(predicate, name):
                    deadline = time.monotonic() + 12
                    while time.monotonic() < deadline and app.poll() is None:
                        if predicate():
                            return
                        time.sleep(.025)
                    raise RuntimeError(f'{name}: {log.read_text()}')

                wait(lambda: pixel(200, 65) == (0x00aa55 if launch else 0xcc2244), 'initial or restored color')
                wait(lambda: 'XHR=from-rust' in log.read_text() and 'FETCH=from-rust' in log.read_text(), 'Rust XHR and fetch')
                if not launch:
                    assert pixel(401, 65) == 0x112233 and pixel(220, 260) == 0xffcc00
                    assert pixel(140, 190) == 0xed7a36 and 'CLIP=c' in log.read_text() and 'RNC=c' in log.read_text()
                    wait(lambda: pixel(760, 40) == 0xcc3388 and 'SIZE=2x1' in log.read_text() and 'IMAGE_READY' in log.read_text(), 'bundled PNG')
                    button(180, 60)
                    wait(lambda: any(pixel(x, 190) == 0xed7a36 for x in range(200, 321, 30)), 'Reanimated intermediate frame')
                    wait(lambda: pixel(380, 190) == 0xed7a36 and 'WORKLET_FINISHED' in log.read_text(), 'Worklet to RN')
                    wait(lambda: pixel(200, 65) == 0x00aa55 and 'SAVED' in log.read_text(), 'Pressable and storage')
                    events = ['REMOTE_SIZE=2x1', 'CACHED_WIDTH=2', 'REMOTE_END', 'REMOTE_ERROR', 'ERROR_END']
                    wait(lambda: pixel(600, 280) == 0xcc3388 and all(event in log.read_text() for event in events), 'remote image')
                    wait(lambda: pixel(740, 280) == 0xcc3388 and 'POST_IMAGE=loaded' in log.read_text(), 'POST image request options')
                    seen = set()
                    deadline = time.monotonic() + 4
                    while time.monotonic() < deadline and app.poll() is None:
                        value = pixel(440, 280)
                        red, green, blue = (value >> 16) & 255, (value >> 8) & 255, value & 255
                        if red > 200 and green < 80 and blue < 80: seen.add('red')
                        if blue > 200 and red < 80 and green < 80: seen.add('blue')
                        if {'red', 'blue'} <= seen: break
                        time.sleep(.04)
                    assert {'red', 'blue'} <= seen, (seen, hex(pixel(440, 280)), log.read_text())
                    wait(lambda: pixel(740, 325) == 0x00ff00, 'defaultSource fallback on image error')
                    assert sorted(server.images) == ['/image-request:ok', '/image.png', '/image.png?invalid'], server.images
                    if https:
                        wait(lambda: pixel(628, 388) in (0x61dafb, 0x61dbfb) and 'HTTPS=288x288' in log.read_text(), 'HTTPS image')
                    wait(lambda: 60 < pixel(25, 200) >> 16 < 110, 'RN native opacity')
                    button(530, 195)
                    key('x')
                    wait(lambda: 'EDIT=' in log.read_text(), 'selection input')
                    sample = [hex(pixel(720, y)) for y in [170, 190, 220]]
                    edits = [line for line in log.read_text().splitlines() if line.startswith(('KEY=', 'EDIT='))]
                    assert (edits, sample) == (['KEY=x', 'EDIT=axbc'], ['0x112233', '0xff', '0xff']), (edits, sample)
                    key(0xff08)
                    key(0xff0d)
                    wait(lambda: 'KEY=Enter' in log.read_text(), 'return key')
                    assert [line for line in log.read_text().splitlines() if line.startswith('KEY=')] == ['KEY=x', 'KEY=Backspace', 'KEY=Enter']
                    button(645, 195)
                    key('a')
                    wait(lambda: pixel(690, 215) == 0x357a46, 'controlled input formatting')
                    key('b')
                    wait(lambda: 'FORMATTED=🟢ab' in log.read_text(), 'UTF-16 caret after formatting')
                    button(690, 40)
                    key('a', True)
                    key('c', True)
                    key('x', True)
                    button(60, 125)
                    key('a')
                    key('b')
                    key('v', True)
                    wait(lambda: pixel(200, 120) == 0x44bbcc, 'controlled TextInput and paste')
                    key('a', True)
                    key('x', True)
                    wait(lambda: pixel(200, 120) == 0xffffff, 'select and cut')
                    key('v', True)
                    wait(lambda: pixel(200, 120) == 0x44bbcc, 'cut text restored')
                    key(0xff51, shift=True)
                    key('c', True)
                    key(0xffff)
                    wait(lambda: pixel(200, 120) == 0xffffff, 'delete selected character')
                    key('v', True)
                    wait(lambda: pixel(200, 120) == 0x44bbcc, 'copy selected character')
                    if ime:
                        key('a', True)
                        key(0xff08)
                        wait(lambda: pixel(200, 120) == 0xffffff, 'clear input')
                        key(' ', True)
                        time.sleep(.25)
                        for char in 'gks':
                            key(char)
                        wait(lambda: any(pixel(x, y) != 0xffffff for y in range(101, 159, 2) for x in range(1, 20, 2)), 'visible preedit')
                        assert log.read_text().split('TYPED=')[-1].splitlines()[0] == ''
                        for char in 'rmf':
                            key(char)
                        key(' ', True)
                        wait(lambda: pixel(200, 120) == 0x008877, 'Fcitx5 한글 commit')
                        key('a', True)
                        for char in 'abc':
                            key(char)
                        wait(lambda: pixel(200, 120) == 0x44bbcc, 'replace Hangul selection')
                    wait(lambda: pixel(660, 525) == 0x996633, 'nested scroll initial position')
                    button(660, 490, 5)
                    wait(lambda: pixel(660, 525) == 0x338855 and 'INNER=10' in log.read_text() and
                         'OUTER=' in log.read_text(), 'nested wheel remainder')
                    button(80, 380, 5)
                    button(80, 380, 5)
                    wait(lambda: pixel(220, 260) == 0x2255aa, 'ScrollView wheel')
                    assert pixel(200, 120) == 0x44bbcc and pixel(200, 200) == 0x112233
                    button(620, 70)
                    wait(lambda: pixel(220, 260) == 0xffcc00, 'RN scrollTo command')
                    button(480, 70)
                    wait(lambda: pixel(220, 260) == 0x2255aa and pixel(220, 560) == 0x2255aa, 'animated scroll intermediate')
                    wait(lambda: pixel(220, 560) == 0x339955, 'RN scrollToEnd command')
                else:
                    button(180, 60)
                    wait(server.pending.is_set, 'image download started')
                    wait(lambda: pixel(140, 190) != 0xed7a36 and 'WORKLET_FINISHED' not in log.read_text(), 'close while animating')
                    assert not server.disconnected.is_set()
                close(lib, conn)
                assert app.wait(timeout=6) == 0, log.read_text()
                if launch:
                    assert server.disconnected.wait(2), 'image connection still open after exit'
            finally:
                if app.poll() is None:
                    app.kill()
                    app.wait()
    lib.XCloseDisplay(conn)


with tempfile.TemporaryDirectory(prefix='unikit-hermes-') as directory, http.server.ThreadingHTTPServer(('127.0.0.1', 0), Probe) as server:
    server.pending = threading.Event()
    server.disconnected = threading.Event()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with virtual_display(Path(directory)) as screen, input_method(Path(directory), screen) as ime:
        exercise(Path(directory), screen, server, ime)
    server.shutdown()
print('Linux RN + Hermes + Rustra: Fabric/Yoga, Clay pixels, PNG, pointer, keyboard, IME commit, clipboard, animated scroll, RN Animated, Reanimated, Worklets, HTTP and persisted state passed')
if '--ime' in sys.argv:
    print('Fcitx5 Hangul preedit and commit passed')
if '--https' in sys.argv:
    print('External HTTPS image dimensions and pixels passed')
