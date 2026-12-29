import base64
import ctypes as c
import json
import os
from pathlib import Path
import shutil
import subprocess as sp
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from smoke import ROOT, close, focus_window, virtual_display


def build(tmp):
    app = tmp/'app'
    shutil.copytree(ROOT/'test/clay/compat', app, ignore=shutil.ignore_patterns('node_modules'))
    shutil.copy(ROOT/'test/reanimated/babel.config.js', app)
    (app/'marker@2x.jpg').write_bytes(base64.b64decode(
        '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/2wBDAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAARCAAEAAgDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAK/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AaA75HD//2Q=='))
    (app/'assets/fonts').mkdir(parents=True)
    shutil.copy('/usr/share/fonts/liberation/LiberationMono-Regular.ttf', app/'assets/fonts/MonoAlias.ttf')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=app, check=True)
    cli = ['node', ROOT/'bin/unikit-engine.mjs']
    sp.run([*cli, 'build', app, '--output', tmp/'bundle'], check=True)
    plan = json.loads(sp.check_output([*cli, 'doctor', app]))
    adapters = {item['adapter'] for item in plan['nativePackages'] if item['support'] == 'partial'}
    assert {'RNSScreen', 'RNSVGSvgView', 'RNGestureHandlerModule', 'WorkletsModule', 'ReanimatedModule'} <= adapters
    return tmp/'bundle'


def exercise(tmp, display, bundle):
    binary = ROOT/'runtime/rust/target/debug'
    env = dict(os.environ, DISPLAY=display, UNIKIT_CLAY_LIBRARY=str(binary/'clay-sdk/lib/liblynx.so'),
               UNIKIT_CLAY_ICU=str(binary/'clay-sdk/data/icudtl.dat'))
    env.pop('WAYLAND_DISPLAY', None)
    env.pop('WAYLAND_SOCKET', None)
    lib, xt = c.CDLL('libX11.so.6'), c.CDLL('libXtst.so.6')
    lib.XOpenDisplay.restype = lib.XGetImage.restype = c.c_void_p
    lib.XDefaultRootWindow.restype = lib.XGetPixel.restype = c.c_ulong
    conn = c.c_void_p(lib.XOpenDisplay(display.encode()))
    root = c.c_ulong(lib.XDefaultRootWindow(conn))
    log = tmp/'compat.log'

    def pixel(x, y):
        image = c.c_void_p(lib.XGetImage(conn, root, x, y, 1, 1, c.c_ulong(-1), 2))
        color = lib.XGetPixel(image, 0, 0)
        lib.XDestroyImage(image)
        return color

    def move(x, y):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        lib.XSync(conn, 0)

    def press(down):
        xt.XTestFakeButtonEvent(conn, 1, down, 0)
        lib.XSync(conn, 0)

    def click(y):
        move(80, y)
        press(1)
        press(0)

    def wait(predicate, label):
        deadline = time.monotonic() + 6
        while time.monotonic() < deadline and app.poll() is None:
            if predicate():
                return
            time.sleep(.025)
        samples = [hex(pixel(x, y)) for x, y in [(10, 40), (10, 120), (40, 320), (120, 320), (220, 320)]]
        raise RuntimeError(f'{label}: {samples} {log.read_text()}')

    with log.open('w') as out:
        app = sp.Popen([binary/'unikit-fabric', 'Compat', bundle, tmp/'store.sqlite'], env=env, stderr=out, stdout=out)
        try:
            wait(lambda: pixel(10, 40) == 0xaa2255, 'initial native stack')
            focus_window(lib, conn)
            click(40)
            wait(lambda: pixel(10, 40) == 0x009955, 'JS tap')
            move(80, 180)
            press(1)
            wait(lambda: 'EVENT=hold' in log.read_text(), 'timed worklet')
            press(0)
            click(420)
            wait(lambda: pixel(10, 120) != 0xffbb11, 'timing')
            move(40, 120)
            press(1)
            move(65, 120)
            move(160, 120)
            wait(lambda: 'EVENT=cancelled' in log.read_text() and pixel(150, 120) == 0xffbb11, 'pan interrupts timing')
            press(0)
            wait(lambda: 'EVENT=spring' in log.read_text() and pixel(290, 120) == 0xffbb11, 'pan spring')
            click(250)
            wait(lambda: pixel(10, 40) == 0x0099ee, 'push')
            click(40)
            wait(lambda: pixel(10, 40) == 0x009955 and pixel(290, 120) == 0xffbb11, 'pop preserves state')
            wait(lambda: [pixel(x, 320) for x in (40, 120, 220)] == [0xcc3355, 0x1144cc, 0x339966], 'SVG')
            assert any(pixel(x, y) == 0xffffff for y in range(362, 386) for x in range(125, 150)), 'bundled font'
            def jpeg():
                rgb = pixel(320, 320)
                return (rgb >> 16 >= 250 and 122 <= (rgb >> 8 & 255) <= 132 and 29 <= (rgb & 255) <= 39
                        and pixel(317, 320) == 0x223344)

            wait(jpeg, 'centered @2x JPEG')
            wait(lambda: pixel(10, 565) == 0x1122aa and pixel(130, 565) == 0x223344, 'clipped SVG')
            move(50, 520)
            press(1)
            move(150, 515)
            wait(lambda: 'EVENT=manual' in log.read_text(), 'manual UI activation')
            move(150, 460)
            press(0)
            assert pixel(50, 530) == 0x889933 and 'EVENT=scroll' not in log.read_text()
            move(50, 520)
            press(1)
            move(50, 485)
            wait(lambda: 'EVENT=scroll' in log.read_text(), 'vertical drag')
            move(160, 460)
            press(0)
            wait(lambda: pixel(50, 530) == 0x994411, 'scroll wins before manual activation')
            for event in ['hold', 'cancelled', 'spring', 'manual', 'scroll']:
                assert log.read_text().count('EVENT=' + event) == 1
            move(80, 180)
            press(1)
            close(lib, conn)
            assert app.wait(timeout=6) == 0, log.read_text()
        finally:
            if app.poll() is None:
                app.kill()
                app.wait()
            lib.XCloseDisplay(conn)


with tempfile.TemporaryDirectory(prefix='unikit-compat-') as directory:
    tmp = Path(directory)
    bundle = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else build(tmp)
    with virtual_display(tmp) as display:
        exercise(tmp, display, bundle)
print('Hermes Fabric: gestures, Worklet cancellation and spring, navigation push/pop, @2x JPEG, SVG and font passed')
