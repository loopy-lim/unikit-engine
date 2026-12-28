from pathlib import Path
import re
import shutil
import subprocess as sp
import tempfile
import time
from smoke import ROOT, smoke


def exercise(out, lib, conn, env, app):
    deadline = time.monotonic() + 5
    while app.poll() is None and time.monotonic() < deadline:
        frames = re.findall(r'presented 800x600 A Rich Text (\d+)', (out/'host.log').read_text(errors='replace'))
        if frames and int(frames[-1]) > 0:
            break
        time.sleep(.05)
    else:
        raise RuntimeError(f'Missing onLayout: {out}')
    height = int(frames[-1])
    path = out/'runs.png'
    sp.run(['import', '-window', 'root', path], env=env, check=True, timeout=5)
    rgb = sp.check_output(['magick', path, '-depth', '8', 'rgb:-'])
    def points(color):
        target = bytes.fromhex(color)
        return [(i % 800, i // 800) for i in range(80*800, 180*800) if rgb[3*i:3*i+3] == target]
    red, green, blue, marker = map(points, ['ff0000', '00aa00', '0000ff', 'ff00ff'])
    def ink_height(pixels):
        ys = [y for x, y in pixels]
        return max(ys) - min(ys) + 1
    if not (40 <= height <= 60 and marker and marker[0][1] == 80 + height and
            len(red) > 500 and len(blue) > 500 and green and
            max(red)[0] < min(green)[0] < min(blue)[0] < max(green)[0] and
            ink_height(red) == ink_height(blue) > ink_height(green) and
            max(y for x, y in red + green + blue) < 80 + height):
        raise RuntimeError(f'Wrong runs or layout: {height} {len(red)} {len(green)} {len(blue)} {path}')
    def ink(x1, x2, y1, y2):
        return sum(rgb[(800*y+x)*3] < 128 for y in range(y1, y2) for x in range(x1, x2))
    if not (ink(0, 100, 200, 234) > 300 and ink(118, 150, 200, 220) < ink(268, 300, 200, 220)
            and ink(118, 150, 220, 234) > 0 and ink(0, 300, 235, 300) == 0):
        raise RuntimeError(f'Wrong tail, clip or line count in {path}')
    for x, y, expected in [(0, 320, 'ffffff'), (80, 327, '9933ff'), (80, 328, 'dddddd'),
                           (80, 412, '9933ff'), (201, 370, 'ffff00'), (209, 370, 'dddddd'),
                           (280, 322, 'ff0000'), (280, 323, 'dddddd'), (355, 370, '00ff00'),
                           (354, 370, 'dddddd'), (280, 413, '0000ff'), (280, 412, 'dddddd'),
                           (480, 327, '9933ff'), (480, 328, '00ff00'), (409, 329, '9933ff'),
                           (22, 450, 'ff0000'), (317, 451, '0000ff')]:
        offset = 3*(800*y+x)
        if rgb[offset:offset+3].hex() != expected:
            raise RuntimeError(f'Border {x},{y}: {rgb[offset:offset+3].hex()} != {expected} in {path}')
    print('Mixed text layout', height, 'ink', len(red), len(green), len(blue), 'tail/clip and borders OK', flush=True)


with tempfile.TemporaryDirectory(prefix='unikit-rich-') as temp:
    project = Path(temp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(ROOT/'test/rich-text/index.js', project/'index.js')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"RichText"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in ('dev', 'aot'):
        smoke(mode, str(project), 'Rich Text', exercise)
