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
    (app/'marker.webp').write_bytes(base64.b64decode('UklGRiIAAABXRUJQVlA4TBYAAAAvB0ABAAdQxEq0tf8BgCD8b5uI6H8I'))
    (app/'assets/fonts').mkdir(parents=True)
    shutil.copy('/usr/share/fonts/liberation/LiberationMono-Regular.ttf', app/'assets/fonts/MonoAlias.ttf')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=app, check=True)
    cli = ['node', ROOT/'bin/unikit-engine.mjs']
    sp.run([*cli, 'build', app, '--engine', 'clay', '--output', tmp/'bundle'], check=True)
    plan = json.loads(sp.check_output([*cli, 'doctor', app, '--engine', 'clay']))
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

    def click(y, x=80):
        move(x, y)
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
            click(420)
            wait(lambda: pixel(250, 120) == 0xffbb11, 'reverse timing')
            click(250)

            def details():
                return (pixel(160, 12) == 0xffffff and pixel(10, 90) == 0x0099ee
                        and any(pixel(x, 20) == 0x6622aa for x in range(370, 430))
                        and any(pixel(x, 20) == 0x6622aa for x in range(30, 80))
                        and any(pixel(x, 16) == 0x6622aa for x in range(10, 27)))

            wait(details, 'UI gesture pushes default header during timing')
            wait(lambda: pixel(100, 16) == 0xba3311, 'custom left button')
            click(16, 100)
            wait(lambda: 'EVENT=left' in log.read_text() and details(), 'left action alongside back')
            click(90)
            wait(lambda: pixel(10, 40) == 0xdd6622, 'custom header')
            click(40)
            wait(details, 'custom back')
            click(20, 45)
            wait(lambda: pixel(10, 40) == 0x009955 and pixel(10, 120) == 0xffbb11
                 and 'EVENT=returned' in log.read_text(), 'default back preserves state and animation')
            wait(lambda: [pixel(x, 320) for x in (40, 120, 220)] == [0xcc3355, 0x1144cc, 0x339966], 'SVG')
            wait(lambda: 'EVENT=layout' in log.read_text() and pixel(735, 550) == 0x22ccee, 'LayoutAnimation completion')
            wait(lambda: pixel(520, 440) == 0xff0000 and pixel(540, 440) == 0x00ff00
                 and pixel(555, 475) == 0x0000ff and pixel(589, 509) == 0xff0000, 'Image capInsets nine-slice')
            assert any(pixel(x, y) == 0xffffff for y in range(362, 386) for x in range(125, 150)), 'bundled font'
            def jpeg():
                rgb = pixel(320, 320)
                return (rgb >> 16 >= 250 and 122 <= (rgb >> 8 & 255) <= 132 and 29 <= (rgb & 255) <= 39
                        and pixel(317, 320) == 0x223344)

            wait(jpeg, 'centered @2x JPEG')
            wait(lambda: pixel(670, 315) == 0x1288ad, 'static WebP')
            def gradients():
                red, purple, blue, green, edge = [pixel(x, 320) for x in (385, 440, 495, 560, 616)]
                return (red >> 16 > 225 and blue & 255 > 225 and 110 < purple >> 16 < 145
                        and 110 < purple & 255 < 145 and green & 0xff00 > 0xe000 and edge < 0x2000
                        and pixel(560, 340) == 0 and pixel(630, 320) == 0xcf1055)
            wait(gradients, 'linear and radial gradients')
            wait(lambda: pixel(10, 565) == 0x1122aa and pixel(130, 565) == 0x223344, 'clipped SVG')
            def expanded_svg():
                if not (pixel(410, 90) == 0xff0000 and pixel(382, 62) == 0x009955): return False
                if pixel(465, 90) != 0x00ff00: return False
                if pixel(585, 145) != 0xff8800 or pixel(610, 150) != 0x114477: return False
                if pixel(645, 195) != 0x3399ff: return False
                return True
            move(400, 70)
            wait(expanded_svg, 'expanded SVG elements')
            wait(lambda: any((pixel(x, y) >> 16) > 200 and (pixel(x, y) >> 8 & 255) > 180 and (pixel(x, y) & 255) < 80
                             for x in range(528, 600, 2) for y in range(78, 104, 2)), 'SVG text fill')
            wait(lambda: any((pixel(x, y) >> 16) > 200 and (pixel(x, y) & 255) > 200 and (pixel(x, y) >> 8 & 255) < 80
                             for x in range(528, 600, 2) for y in range(108, 134, 2)), 'SVG TSpan fill')
            wait(lambda: pixel(715, 70) == 0xffffff, 'SVG polygon')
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
            for event in ['hold', 'cancelled', 'spring', 'left', 'returned', 'manual', 'scroll']:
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
print('Hermes Fabric: gestures, Worklet cancellation and spring, native-stack default/custom back, @2x JPEG, expanded SVG and font passed')
