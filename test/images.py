from base64 import b64encode
from pathlib import Path
import json
import shutil
import subprocess as sp
import tempfile
import time
from smoke import ROOT, smoke

DATA = [('png', 'image/png', 'blue.png', '75x50'), ('jpeg', 'image/jpeg', 'green.jpeg', '60x40'),
        ('lossy', 'image/webp', 'lossy.webp', '90x60'), ('lossless', 'image/webp', 'lossless.webp', '60x40'),
        ('alpha', 'image/webp', 'alpha.webp', '75x50'), ('gif', 'image/gif', 'still.gif', '50x25')]
MISMATCH = [('image/jpeg', 'blue.png'), ('image/png', 'green.jpeg'), ('image/webp', 'animated.webp'),
            ('image/webp', 'huge-canvas.webp'), ('image/webp', 'huge-frame.webp'),
            ('image/gif', 'blue.png'), ('image/gif', 'animated.gif'), ('image/gif', 'huge.gif'),
            ('image/gif', 'partial-frame.gif'), ('image/gif', 'empty-canvas.gif'), ('image/gif', 'extra.gif'),
            ('image/gif', 'short-data.gif')]
MALFORMED = ['data:image/png;base64,iVBORw0KGgo=!', 'data:image/png,%89PNG%0D%0A%1A%0A', 'data:image/png;base64,']


def exercise(out, lib, conn, env, app):
    sizes = ' '.join(size for _, _, _, size in DATA)
    rejected = ' '.join(['rejected']*(len(MISMATCH)+len(MALFORMED)))
    label = f'Images 45x30 60x40 75x50 50x25 / 90x60 60x40 75x50 120x80 / rejected rejected rejected rejected rejected rejected rejected / {sizes} / {rejected} SLF/SLFSEF/SEF/SEFSLF'
    deadline = time.monotonic()+5
    while app.poll() is None and time.monotonic() < deadline:
        if f'presented 800x600 {label}' in (out/'host.log').read_text(errors='replace'):
            break
        time.sleep(.05)
    else:
        raise RuntimeError(f'Missing {label}: {out}')
    time.sleep(.2)
    trace = (out/'host.log').read_text(errors='replace')
    if 'data:image/' in trace or [line for line in trace.splitlines() if line.startswith('presented ')][-1] != f'presented 800x600 {label}':
        raise RuntimeError(f'Unexpected image events or URI disclosure: {out}')
    path = out/'images.png'
    sp.run(['import', '-window', 'root', path], env=env, check=True, timeout=5)
    rgb = sp.check_output(['magick', path, '-depth', '8', 'rgb:-'])
    for i in range(3):
        pos = (800*130+75+i*150)*3
        pixel = rgb[pos:pos+3]
        if len(pixel) != 3 or any(abs(value-(255 if i == channel else 0)) > 3 for channel, value in enumerate(pixel)):
            raise RuntimeError(f'Unexpected pixel in {path}: {pixel.hex()}')
    for x, y in [(525, 130), (675, 470)]:
        pos = (y*800 + x)*3
        if rgb[pos:pos+3].hex() != '00ffff':
            raise RuntimeError(f'Unexpected GIF pixel at {x},{y} in {path}')
    red, green, blue, white = 'ff0000', '00ff00', '0000ff', 'ffffff'
    samples = [
        [(5, 5, green), (115, 115, green)],
        [(5, 15, white), (5, 40, red), (60, 60, green), (115, 70, blue), (60, 105, white)],
        [(5, 5, red), (60, 5, green), (115, 115, blue)],
        [(29, 60, white), (35, 60, red), (60, 60, green), (85, 60, blue), (90, 60, white), (60, 44, white)],
        [(5, 5, red), (55, 5, blue), (65, 65, red), (115, 115, blue)],
        [(1, 1, white), (60, 60, 'ff00ff'), (118, 118, white)],
    ]
    for col, points in enumerate(samples):
        for x, y, expected in points:
            pos = ((180+y)*800 + col*120 + x)*3
            if rgb[pos:pos+3].hex() != expected:
                raise RuntimeError(f'{path} column {col} at {x},{y}: {rgb[pos:pos+3].hex()} != {expected}')
    for x, y, expected in [(39, 60, white), (40, 60, red), (79, 60, red), (80, 60, white), (60, 49, white), (60, 50, red)]:
        pos = ((300+y)*800 + x)*3
        if rgb[pos:pos+3].hex() != expected:
            raise RuntimeError(f'Wrong @2x size at {x},{y} in {path}')
    for x in (180, 300, 420):
        pos = (360*800 + x)*3
        if rgb[pos:pos+3].hex() != 'ffaa00':
            raise RuntimeError(f'Empty image did not preserve background at {x} in {path}')
    for x, expected in [(75, red), (330, blue)]:
        pos = (470*800 + x)*3
        pixel = rgb[pos:pos+3]
        if len(pixel) != 3 or any(abs(value-int(expected[2*channel:2*channel+2], 16)) > 3 for channel, value in enumerate(pixel)):
            raise RuntimeError(f'Unexpected lossy WebP pixel at {x},470 in {path}: {pixel.hex()}')
    for x, y, expected in [(225, 50, green), (405, 50, 'ff00ff'), (494, 50, white), (495, 50, 'ffff00'), (554, 50, 'ffff00'), (555, 50, white), (500, 29, white), (500, 30, 'ffff00'), (500, 69, 'ffff00'), (500, 70, white)]:
        pos = ((420+y)*800 + x)*3
        if rgb[pos:pos+3].hex() != expected:
            raise RuntimeError(f'{path} WebP at {x},{y}: {rgb[pos:pos+3].hex()} != {expected}')
    for x, expected, tolerance in [(45, blue, 0), (135, green, 3), (225, red, 3), (315, green, 0), (370, blue, 4), (430, 'ff00ff', 0), (495, 'ef9742', 0), (585, 'fefaca', 0), (675, blue, 0)]:
        pos = (550*800 + x)*3
        pixel = rgb[pos:pos+3]
        if len(pixel) != 3 or any(abs(value-int(expected[2*channel:2*channel+2], 16)) > tolerance for channel, value in enumerate(pixel)):
            raise RuntimeError(f'Unexpected data URI pixel at {x},550 in {path}: {pixel.hex()}')
    print(label, 'resize modes, tint, rounded clip, @2x, empty sources, GIF, WebP lossy, lossless, alpha and data URI sizes, pixels OK', flush=True)


def budget(out, lib, conn, env, app):
    deadline = time.monotonic()+5
    while app.poll() is None and time.monotonic() < deadline:
        trace = (out/'host.log').read_text(errors='replace')
        if 'presented 800x600 Budget 1/1' in trace:
            break
        time.sleep(.05)
    else:
        raise RuntimeError(f'Missing image budget events: {out}')
    path = out/'budget.png'
    sp.run(['import', '-window', 'root', path], env=env, check=True, timeout=5)
    rgb = sp.check_output(['magick', path, '-crop', '1x1+40+120', '-depth', '8', 'rgb:-'])
    if rgb.hex() != '00ff00':
        raise RuntimeError(f'Unchanged raster lost during oversized batch: {path}')


with tempfile.TemporaryDirectory(prefix='unikit-images-') as temp:
    project = Path(temp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(ROOT/'test/images/index.js', project/'index.js')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"Images"}')
    for name, size, color in [('red.jpg', '45x30', 'red'), ('green.jpeg', '60x40', 'lime'), ('blue.png', '75x50', 'blue')]:
        sp.run(['magick', '-size', size, 'xc:'+color, project/name], check=True)
    sp.run(['magick', '-size', '60x30', 'xc:lime', '-fill', 'red', '-draw', 'rectangle 0,0 9,29',
            '-fill', 'blue', '-draw', 'rectangle 50,0 59,29', project/'bands.png'], check=True)
    sp.run(['magick', '-size', '80x40', 'xc:red', project/'only@2x.png'], check=True)
    shutil.copyfile(project/'blue.png', project/'wrong.jpg')
    sp.run(['magick', '-size', '90x60', 'xc:red', project/'lossy.webp'], check=True)
    sp.run(['magick', '-size', '60x40', 'xc:lime', '-define', 'webp:lossless=true', project/'lossless.webp'], check=True)
    sp.run(['magick', '-size', '75x50', 'xc:none', '-fill', 'blue', '-draw', 'rectangle 0,0 29,49', project/'alpha.webp'], check=True)
    sp.run(['magick', '-size', '120x80', 'xc:yellow', '-define', 'webp:lossless=true', project/'pair@2x.webp'], check=True)
    sp.run(['magick', '-size', '20x20', 'xc:red', '-size', '20x20', 'xc:blue', '-loop', '0', project/'animated.webp'], check=True)
    shutil.copyfile(project/'blue.png', project/'wrong.webp')
    sp.run(['magick', '-size', '50x25', 'xc:cyan', project/'still.gif'], check=True)
    sp.run(['magick', '-size', '20x20', 'xc:red', 'xc:blue', '-loop', '0', project/'animated.gif'], check=True)
    gif = (project/'still.gif').read_bytes()
    (project/'truncated.gif').write_bytes(gif[:-1])
    (project/'partial-frame.gif').write_bytes(gif[:-1]+b',;')
    (project/'empty-canvas.gif').write_bytes(gif[:6]+b'\0\0'+gif[8:])
    (project/'extra.gif').write_bytes(gif+b';')
    block = gif.index(b',') + 11
    (project/'short-data.gif').write_bytes(gif[:block]+b'\x01'+gif[block+1:block+2]+b'\0;')
    (project/'huge.gif').write_bytes(gif[:6]+b'\x01\x10'+gif[8:])
    for name, source, chunk, offset, patch in [('huge-canvas.webp', 'alpha.webp', b'VP8X', 4, b'\xff\x3f\x00'*2), ('huge-frame.webp', 'lossless.webp', b'VP8L', 1, b'\xff\xff\xff\x0f')]:
        data = bytearray((project/source).read_bytes())
        start = data.index(chunk)+8+offset
        data[start:start+len(patch)] = patch
        (project/name).write_bytes(data)

    def inline(mime, name):
        return f'data:{mime};base64,' + b64encode((project/name).read_bytes()).decode()

    (project/'data.js').write_text('module.exports = '+json.dumps(
        {key: inline(mime, name) for key, mime, name, _ in DATA}
        | {'malformed': MALFORMED[0], 'rejected': [inline(mime, name) for mime, name in MISMATCH]+MALFORMED})+';\n')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in ('dev', 'aot', 'run'):
        smoke(mode, str(project), 'Images', exercise)
    if len(inline('image/png', 'blue.png')) <= 256:
        raise RuntimeError('Fixture does not exceed the remaining batch budget')
    shutil.copyfile(ROOT/'test/images/budget.js', project/'index.js')
    smoke('dev', str(project), 'Budget', budget)
