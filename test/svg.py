import ctypes as c
import os
from pathlib import Path
import shutil
import subprocess as sp
import sys
import tempfile
import time
from smoke import ROOT, smoke


def exercise(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')
    log = out / 'host.log'

    def wait_step(step):
        deadline = time.monotonic() + 5
        marker = f'SVG step={step}'
        while app.poll() is None and time.monotonic() < deadline:
            frames = [
                line
                for line in log.read_text(errors='replace').splitlines()
                if line.startswith('presented ')
            ]
            if frames and marker in frames[-1]:
                return
            time.sleep(0.04)
        raise RuntimeError(f'Missing {marker}: {log}')

    def capture(name):
        path = out / f'{name}.png'
        sp.run(['import', '-window', 'root', path], env=env, check=True, timeout=5)
        data = sp.check_output(
            ['magick', path, '-crop', '800x600+0+0', '-depth', '8', 'rgb:-'], timeout=5
        )
        if len(data) != 800 * 600 * 3:
            raise RuntimeError(f'Missing frame pixels: {path}')
        return data

    def rgb_at(data, x, y):
        pos = (y * 800 + x) * 3
        return tuple(data[pos : pos + 3])

    def expect_hex(data, x, y, expected, label):
        actual = bytes(rgb_at(data, x, y)).hex()
        if actual != expected:
            raise RuntimeError(
                f'{label} at ({x},{y}): expected #{expected}, got #{actual} ({out})'
            )

    def click_next():
        xt.XTestFakeMotionEvent(conn, -1, 680, 32, 0)
        for down in (1, 0):
            xt.XTestFakeButtonEvent(conn, 1, down, 0)
        lib.XSync(conn, 0)

    wait_step(0)
    frame0 = capture('step0')

    for x, y, expected, label in [
        (45, 120, 'e2e8f0', 'viewBox meet left letterbox'),
        (195, 120, 'e2e8f0', 'viewBox meet right letterbox'),
        (85, 85, 'dc2626', 'viewBox meet Rect'),
        (120, 120, '2563eb', 'viewBox meet Circle'),
        (300, 110, '059669', 'viewBox slice fill'),
        (300, 62, 'ffffff', 'viewBox slice top clip'),
        (300, 158, 'ffffff', 'viewBox slice bottom clip'),
        (382, 72, 'ffffff', 'rounded Rect outer corner'),
        (400, 110, 'f59e0b', 'preserveAspectRatio=none Rect'),
        (460, 110, '7c3aed', 'preserveAspectRatio=none Ellipse'),
        (40, 250, '0ea5e9', 'Path evenodd ring'),
        (70, 250, 'ffffff', 'Path evenodd hole'),
        (170, 235, 'ec4899', 'Polygon interior'),
        (135, 280, 'ffffff', 'Polygon exterior'),
        (65, 320, '16a34a', 'Polyline stroke'),
        (65, 340, 'ffffff', 'Polyline fill=none interior'),
        (140, 330, '9333ea', 'Line dash 1'),
        (160, 330, 'ffffff', 'Line dash gap'),
        (180, 330, '9333ea', 'Line dash 2'),
        (320, 240, 'ea580c', 'Svg inherited fill'),
        (290, 240, '1d4ed8', 'Svg inherited stroke'),
        (400, 240, '0d9488', 'G currentColor from Svg'),
        (470, 240, 'be123c', 'Rect color override for currentColor'),
        (450, 330, 'ffffff', 'unknown url(#missing) brush respected'),
        (610, 270, '2563eb', 'dynamic step 0 left'),
        (660, 270, '2563eb', 'dynamic step 0 center'),
        (80, 410, '111827', 'non-scaling-stroke line'),
        (80, 416, 'ffffff', 'non-scaling-stroke thickness preserved'),
        (200, 440, 'ffffff', 'root transform origin cleared'),
    ]:
        expect_hex(frame0, x, y, expected, label)

    overlap = rgb_at(frame0, 340, 330)
    if not (123 <= overlap[0] <= 133 and 123 <= overlap[1] <= 133 and overlap[2] >= 253):
        raise RuntimeError(f'Group opacity compositing mismatch at (340,330): {overlap} ({out})')

    root_alpha = rgb_at(frame0, 270, 440)
    if not (root_alpha[0] >= 253 and 123 <= root_alpha[1] <= 133 and 123 <= root_alpha[2] <= 133):
        raise RuntimeError(f'Root opacity/transform mismatch at (270,440): {root_alpha} ({out})')

    click_next()
    wait_step(1)
    frame1 = capture('step1')
    expect_hex(frame1, 610, 270, 'ffffff', 'dynamic step 1 cleared previous rect')
    expect_hex(frame1, 660, 270, '16a34a', 'dynamic step 1 updated fill')
    expect_hex(frame1, 715, 270, '16a34a', 'dynamic step 1 translated rect')

    click_next()
    wait_step(2)
    frame2 = capture('step2')
    expect_hex(frame2, 660, 270, 'ffffff', 'dynamic step 2 display=none hidden')

    click_next()
    wait_step(0)
    frame3 = capture('step3')
    if frame3 != frame0:
        raise RuntimeError(f'SVG restoration frame mismatch: {out}')
    print('SVG viewBox, shapes, inheritance, group opacity, transforms, unknown brush and updates OK')


with tempfile.TemporaryDirectory(prefix='unikit-svg-') as temp:
    project = Path(temp) / 'app'
    project.mkdir()
    os.environ['XDG_CACHE_HOME'] = str(Path(temp) / 'cache')
    for name in ('package.json', 'bun.lock', 'index.js'):
        shutil.copyfile(ROOT / 'test/svg' / name, project / name)
    (project / 'babel.config.js').write_text(
        "module.exports = {presets:['module:@react-native/babel-preset']};"
    )
    (project / 'app.json').write_text('{"name":"SvgFixture"}')
    sp.run(
        ['bun', 'install', '--ignore-scripts', '--frozen-lockfile'],
        cwd=project,
        check=True,
        stdout=sp.DEVNULL,
    )
    for mode in sys.argv[1:] or ('dev', 'aot'):
        smoke(mode, str(project), 'SVG', exercise)
