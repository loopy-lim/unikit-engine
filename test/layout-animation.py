import ctypes as c
from pathlib import Path
import re
import shutil
import subprocess as sp
import tempfile
import time
from smoke import ROOT, smoke


def exercise(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')
    log = out/'host.log'

    def click(x, y=85):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        for pressed in (1, 0):
            xt.XTestFakeButtonEvent(conn, 1, pressed, 0)
        lib.XSync(conn, 0)

    def wait(state):
        end = time.monotonic()+4
        while app.poll() is None and time.monotonic() < end:
            frames = re.findall(r'^presented 800x600 A Transitions (.*)$', log.read_text(errors='replace'), re.M)
            if frames and frames[-1] == state:
                return
            time.sleep(.025)
        raise RuntimeError(f'No transition state {state} in {log}')

    def pixels(name):
        path = out/f'{name}.png'
        sp.run(['import', '-window', 'root', path], check=True, env=env, timeout=5)
        rgb = sp.check_output(['magick', path, '-crop', '800x600+0+0', '-depth', '8', 'rgb:-'], timeout=5)
        if len(rgb) != 800*600*3:
            raise RuntimeError(f'Incomplete transition frame: {path}')
        return rgb

    def capture(name):
        path = out/f'{name}.png'
        rgb = pixels(name)
        row = rgb[210*2400:211*2400]
        box = bytes.fromhex('14745a')
        left = row.find(box)
        if left < 0 or left % 3 or row.count(box) != 120:
            raise RuntimeError(f'Invalid moving box in {path}')
        def pixel(x):
            start = (360*800+x)*3
            return rgb[start:start+3]
        r, g, b = pixel(110)
        if r != g or b != 255 or pixel(52) != pixel(110) or pixel(167) != pixel(110) or pixel(390).hex() != 'ca4848':
            raise RuntimeError(f'Unexpected fade or damaged sibling in {path}')
        return left//3, r

    def transition(forward, name):
        start, finish = ((50, 255), (450, 0)) if forward else ((450, 0), (50, 255))
        if capture(name+'-start') != start:
            raise RuntimeError(f'Wrong initial position: {out}')
        click(70 if forward else 710)
        if not forward:
            wait('0 done=1 fail=0 hits=1')
            time.sleep(.08)
            if capture('delay') != start:
                raise RuntimeError(f'Moved before the configured delay: {out}')
        end = time.monotonic()+3
        samples = []
        while app.poll() is None and time.monotonic() < end:
            sample = capture(f'{name}-{len(samples)}')
            if sample == finish:
                break
            if sample != start and (not samples or sample != samples[-1]):
                samples.append(sample)
            time.sleep(.05)
        else:
            raise RuntimeError(f'No final frame: {out}')
        if len(samples) < 3 or sorted(samples, reverse=not forward) != samples:
            raise RuntimeError(f'Missing intermediate motion {name}: {samples} in {out}')
        if not forward and samples[0][0] < 290:
            raise RuntimeError(f'Delayed animation skipped the start of its curve: {samples} in {out}')
        for x, red in samples:
            if not 50 <= x <= 450 or abs(red-255*(450-x)/400) > 3:
                raise RuntimeError(f'Unsynchronized move and fade: {samples} in {out}')
        print(name, 'intermediate position/opacity pairs', samples, flush=True)

    def widths(y, name, *colors):
        click(660, y)
        start = time.monotonic()
        samples = []
        while app.poll() is None and time.monotonic()-start < 1.05:
            row = pixels(f'{name}-{len(samples)}')[510*2400:511*2400]
            samples.append(tuple(row.count(bytes.fromhex(color)) for color in colors))
            time.sleep(.025)
        print(name, 'widths', samples, flush=True)
        return samples

    wait('0 done=0 fail=0 hits=0')
    spring = widths(344, 'spring', 'ef8521', '6534ac')
    if not spring or spring[-1] != (8, 48) or not any(a == 0 and 0 < b < 48 for a, b in spring):
        raise RuntimeError(f'Expected clamped and positive spring undershoot and recovery in {out}')
    if not any(a > 20 and b > 48 for a, b in spring):
        raise RuntimeError(f'Missing early spring widths in {out}')
    scale = [w for w, in widths(424, 'scale', '15559b')]
    if len(set(scale)) < 4 or scale != sorted(scale) or scale[-1] != 120:
        raise RuntimeError(f'Expected expanding scale in {out}')
    transition(True, 'create')
    wait('1 done=1 fail=0 hits=0')
    click(490, 210)
    wait('1 done=1 fail=0 hits=1')
    transition(False, 'delete')
    wait('0 done=2 fail=0 hits=1')
    click(390)
    wait('0 done=2 fail=1 hits=1')
    click(550)
    time.sleep(.2)
    mark = log.stat().st_size
    time.sleep(.35)
    if 'presented 800x600' in log.read_bytes()[mark:].decode(errors='replace'):
        raise RuntimeError(f'Unconsumed config kept scheduling frames: {log}')
    click(100, 210)
    wait('0 done=3 fail=1 hits=2')
    click(230)
    wait('1 done=4 fail=1 hits=2')
    click(230)
    time.sleep(.22)
    x, red = capture('interrupted-delete')
    if not 50 < x < 450 or not 0 < red < 255:
        raise RuntimeError(f'Expected a running animation before reversal: {out}')
    click(230)
    wait('1 done=6 fail=1 hits=2')
    if capture('reversed') != (450, 0):
        raise RuntimeError(f'Unexpected result of overlapping animations: {out}')
    click(230)
    time.sleep(.22)
    x, red = capture('close-during-delete')
    if not 50 < x < 450 or not 0 < red < 255:
        raise RuntimeError(f'Expected an active deletion: {out}')
    print('LayoutAnimation: Fabric interpolation, direct completion, delay, invalid input, idle config, reversal and close during deletion OK', flush=True)


with tempfile.TemporaryDirectory(prefix='unikit-transitions-') as temp:
    project = Path(temp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(Path(__file__).with_suffix('')/'index.js', project/'index.js')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"LayoutTransitions"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in ('dev', 'aot'):
        smoke(mode, str(project), 'Transitions', exercise)
