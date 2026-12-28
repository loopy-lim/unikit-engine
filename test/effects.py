from pathlib import Path
import re
import shutil
import subprocess as sp
import tempfile
import time
from smoke import ROOT, smoke


def exercise(out, lib, conn, env, app):
    log = out/'host.log'
    deadline = time.monotonic() + 5
    while app.poll() is None and time.monotonic() < deadline:
        frames = re.findall(r'presented 800x600 A Effects (\d+)', log.read_text(errors='replace'))
        if frames and int(frames[-1]) > 0:
            break
        time.sleep(.05)
    else:
        raise RuntimeError(f'Missing onLayout: {out}')
    path = out/'effects.png'
    sp.run(['import', '-window', 'root', path], env=env, check=True, timeout=5)
    rgb = sp.check_output(['magick', path, '-crop', '800x600+0+0', '-depth', '8', 'rgb:-'], timeout=5)
    if len(rgb) != 800*600*3:
        raise RuntimeError(f'Incomplete effects frame: {path}')

    def px(x, y):
        start = (800*y+x)*3
        return rgb[start:start+3]

    def near(x, y, color, tolerance, what):
        actual = px(x, y)
        if any(abs(a-b) > tolerance for a, b in zip(actual, bytes.fromhex(color))):
            raise RuntimeError(f'{what} {x},{y}: {actual.hex()} not within {tolerance} of {color} in {path}')

    def gray(x, y, low, high, what):
        r, g, b = px(x, y)
        if not low <= r <= high or r != g or r != b:
            raise RuntimeError(f'{what} {x},{y}: {px(x, y).hex()} outside gray {low}..{high} in {path}')

    def end(x, y, color, what):
        r, g, b = px(x, y)
        near(x, y, color, 30, what)
        if g > 30:
            raise RuntimeError(f'{what} {x},{y}: {px(x, y).hex()} has green in {path}')

    for x, y in [(100, 150), (215, 100), (221, 100), (222, 100), (280, 136), (536, 100), (600, 134), (386, 100), (494, 124),
                 (80, 338), (143, 272), (17, 300), (80, 268), (220, 350), (220, 250)]:
        near(x, y, 'ffffff', 2, 'background')
    for x, y in [(217, 100), (342, 100), (280, 67), (280, 133)]:
        near(x, y, '00aa00', 0, 'ring shadow')
    for x, y in [(381, 100), (382, 71), (499, 129)]:
        near(x, y, 'ff0000', 0, 'inset shadow')
    for x, y in [(538, 100), (600, 131)]:
        near(x, y, '0000ff', 0, 'object shadow')
    for x, y in [(143, 300), (80, 333)]:
        near(x, y, '000000', 0, 'legacy shadow')
    gray(100, 130, 222, 228, 'stacked blur edge')
    gray(100, 134, 244, 250, 'stacked blur falloff')
    gray(100, 66, 250, 255, 'shadow above')
    gray(220, 332, 215, 223, 'legacy blur edge')
    gray(220, 336, 244, 252, 'legacy blur falloff')
    for x, y, color in [(25, 200, 'ff0000'), (214, 200, '0000ff'), (627, 200, 'ff0000'), (733, 200, '0000ff'),
                        (322, 172, 'ff0000'), (437, 227, '0000ff'), (470, 300, 'ff0000'), (650, 300, '0000ff')]:
        end(x, y, color, 'gradient end')
    for x, y, tolerance in [(120, 200, 12), (560, 300, 12), (380, 300, 10)]:
        near(x, y, '800080', tolerance, 'midpoint')
    for x, y, first, second in [(243, 226, 0, 2), (296, 173, 2, 0)]:
        r, g, b = px(x, y)
        if max(r, b) < 200 or min(r, b) > 60 or g > 30 or (r, g, b)[first] < (r, g, b)[second]:
            raise RuntimeError(f'45deg gradient {x},{y}: {px(x, y).hex()} in {path}')
    near(623, 200, '00ff00', 0, 'border over gradient')
    near(496, 194, 'ffffff', 15, 'radial center')
    near(496, 171, '101010', 15, 'radial edge')
    near(470, 180, '000000', 12, 'radial corner')
    near(690, 300, '9e0061', 4, 'before transition hint')
    near(700, 300, '800080', 4, 'transition hint midpoint')
    near(730, 300, '4200bd', 4, 'after transition hint')
    near(70, 422, '000000', 0, 'implicit black shadow')
    near(210, 422, 'ffffff', 0, 'transparent shadow')
    near(510, 422, 'ffffff', 0, 'transparent legacy shadow')
    near(370, 390, 'ffffff', 4, 'transparent stop, not a hint')
    near(660, 450, '112233', 0, 'box retained after shadow limit')
    near(684, 450, 'ffffff', 0, 'excess shadows omitted')
    near(740, 450, '112233', 0, 'box retained after stop limit')
    if log.read_text(errors='replace').count('Skipping over-budget view shadows or gradients') != 1:
        raise RuntimeError(f'Missing or repeated effect budget warning: {log}')
    for x in (600, 660, 720):
        for dx in (3, 23, 47):
            near(x+dx, 390, 'aaee22', 0, 'malformed hint list')
    for x, expected in [(743, 'aaee22'), (744, 'ff0000'), (764, '0000ff'), (784, 'aaee22')]:
        near(x, 552, expected, 0, 'right edge offset')
    for y, expected in [(541, 'aaee22'), (542, 'ff0000'), (561, 'ff0000'), (562, 'aaee22')]:
        near(750, y, expected, 0, 'bottom edge offset')
    for x, y in [(40, 540), (60, 520), (120, 540), (172, 516), (250, 560), (360, 540), (630, 550), (660, 530)]:
        near(x, y, 'aaee22', 0, 'tile gap')
    for x, y in [(52, 526), (78, 554), (174, 530), (215, 540), (265, 540), (308, 540), (380, 540),
                 (458, 540), (498, 540), (538, 540), (645, 550)]:
        near(x, y, 'ff0000', 0, 'red half of tile')
    for x, y in [(81, 540), (108, 540), (165, 540), (195, 540), (246, 540), (340, 540), (416, 540),
                 (462, 540), (502, 540), (542, 540), (690, 550)]:
        near(x, y, '0000ff', 0, 'blue half of tile')
    print('Box, inset, object and legacy shadows; linear, corner and radial gradients; padding origin and stop fixup OK', flush=True)
    print('Gradient sizing, positioning, no-repeat, repeat-x, space, round and invalid hints OK', flush=True)


with tempfile.TemporaryDirectory(prefix='unikit-effects-') as temp:
    project = Path(temp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(ROOT/'test/effects/index.js', project/'index.js')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"Effects"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in ('dev', 'aot'):
        smoke(mode, str(project), 'Effects', exercise)
