import ctypes as c
import os
import re
import shutil
import subprocess as sp
import sys
import tempfile
import time
from pathlib import Path
from smoke import ROOT, smoke


def exercise(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')
    log = out/'host.log'

    def move(x, y):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        lib.XSync(conn, 0)
        time.sleep(.04)

    def button(number, down):
        xt.XTestFakeButtonEvent(conn, number, down, 0)
        lib.XSync(conn, 0)

    def click(x, y):
        move(x, y)
        button(1, 1)
        button(1, 0)

    def wait(text):
        deadline = time.monotonic()+6
        while app.poll() is None and time.monotonic() < deadline:
            frames = [line for line in log.read_text(errors='replace').splitlines() if line.startswith('presented ')]
            if frames and text in frames[-1]:
                print(frames[-1], flush=True)
                return frames[-1]
            time.sleep(.05)
        raise RuntimeError(f'Missing {text}: {log}')

    def inspect(name, index, y, offset):
        time.sleep(.4)
        image = out/f'{name}-{index}.png'
        sp.run(['import', '-window', 'root', image], env=env, check=True, timeout=5)
        rgb = sp.check_output(['magick', image, '-depth', '8', 'rgb:-'])
        pos = (800*y+500)*3
        expected = ['d8edff', 'ffe8c4', 'cceadd'][index % 3]
        if rgb[pos:pos+3].hex() != expected:
            raise RuntimeError(f'Wrong pixels for {index} in {image}: {rgb[pos:pos+3].hex()}')
        first = 9990 if index == 9999 else index - (y-100)//48
        partial = offset % 48 if offset is not None and not name.endswith('Variable') else 0
        if partial:
            first = offset // 48
        cursor = 100-partial
        for row in range(first, first+10+bool(partial)):
            height = (56 if row % 2 else 40) if name.endswith('Variable') else 48
            color = bytes.fromhex(['d8edff', 'ffe8c4', 'cceadd'][row % 3])
            for py in range(max(cursor, 100), min(cursor+height, 580)):
                start = (800*py+500)*3
                pixel = rgb[start:start+3]
                if pixel != color:
                    raise RuntimeError(f'Row {row} boundary mismatch at {py} in {image}: {pixel.hex()}')
            cursor += height
        click(500, y)
        line = wait(f'A {name} hit={index} y=')
        event, dom = map(int, re.search(r'y=(\d+) dom=(\d+)', line).groups())
        if name == 'FlashVariable' and index in (5000, 9999):
            visible = ','.join(map(str, range(first, first+10)))
            if f'visible={visible} ' not in line:
                raise RuntimeError(f'Unexpected visible rows: {line}')
        raw = re.search(r'raw=([\d.]+)/([\d.]+)', line)
        if not raw or float(raw[1]) != float(raw[2]):
            raise RuntimeError(f'Fractional scroll mismatch: {line}')
        if index == 9999 and f'max={event} ' not in line:
            raise RuntimeError(f'End not reached: {line}')
        estimated = offset is None or (name.endswith('Variable') and index in (5000, 9999))
        if event != dom or (not estimated and event != offset) or (estimated and not 0 < event):
            raise RuntimeError(f'Inconsistent position: {line}')
        live, peak, reused = map(int, re.search(r'live=(\d+) peak=(\d+) reused=(\d+)', line).groups())
        if not 0 < live <= peak < 200:
            raise RuntimeError(f'Unbounded mount count: {line}')
        if name != 'Flat' and index == 5000 and not reused:
            raise RuntimeError('No recycled row instances')
        return line

    def sticky(offset, pinned, colors, y):
        time.sleep(.55)
        image = out/f'Sticky-{offset}.png'
        if image.exists():
            image = out/f'Sticky-{offset}-rerender.png'
        sp.run(['import', '-window', 'root', image], env=env, check=True, timeout=5)
        rgb = sp.check_output(['magick', image, '-depth', '8', 'rgb:-'])
        for dy, expected in enumerate(colors):
            pos = (800*(100+dy)+500)*3
            if rgb[pos:pos+3].hex() != expected:
                raise RuntimeError(f'Sticky {offset} at {dy}: expected {expected}, got {rgb[pos:pos+3].hex()} in {image}')
        click(500, y)
        line = wait(f'A Sticky hit={pinned} y={offset} dom={offset} ')
        if f'pinned={pinned} ' not in line:
            raise RuntimeError(f'Wrong header callback: {line}')

    for name in ('FlashVariable', 'Sticky', 'Measured', 'Flash', 'Flat', 'Legend', 'Variable'):
        wait(f'A {name} ready prefs={expected_prefs}')
        if name == 'Measured':
            inspect(name, 0, 124, 0)
            click(70, 65)
            failed = wait('A Measured unmeasured=5000 ')
            match = re.search(r'last=(\d+) average=48 ', failed)
            if not match or not 7 <= int(match[1]) < 5000:
                raise RuntimeError(f'Incorrect measurement failure: {failed}')
            click(70, 590)
            inspect(name, 7, 352, 108)
            print('FlatList unmeasured index callback and measured retry OK', flush=True)
            click(380, 65)
            continue
        if name == 'Sticky':
            move(500, 220)
            button(5, 1)
            button(5, 0)
            sticky(96, 0, ['238866']*40 + ['d8edff']*56, 115)
            click(70, 65)
            pushed = ['238866']*20 + ['f49933']*40 + ['cceadd']*56
            sticky(460, 0, pushed, 110)
            click(490, 65)
            wait('layer=3')
            sticky(460, 0, pushed, 110)
            click(160, 65)
            sticky(576, 10, ['f49933']*40 + ['ffe8c4']*56, 115)
            click(270, 65)
            sticky(0, 0, ['238866']*40 + ['ffe8c4']*56, 115)
            click(380, 65)
            continue
        initial = inspect(name, 0, 124, 0)
        if name in ('Flash', 'Flat') and 'visible=- ' not in initial:
            raise RuntimeError(f'Interaction gate opened early: {initial}')
        move(500, 220)
        button(5, 1)
        button(5, 0)
        wheel = inspect(name, 2, 124, 96)
        if 'events=BEW ' not in wheel or (name in ('Flash', 'Flat') and 'visible=2,3,4,5,6,7,8,9,10,11 ' not in wheel):
            raise RuntimeError(f'Wheel interaction missing: {wheel}')
        click(70, 65)
        inspect(name, 5000, 124, 240000)
        if name in ('Flat', 'Flash', 'Legend'):
            for x, index, position in [(70, 5010, 216), (210, 5020, 432)]:
                top = position + (-12 if name == 'Flash' else 12)
                click(x, 590)
                inspect(name, index, 124+top, 48*index-top)
            print(f'{name} viewPosition and viewOffset with partial rows OK', flush=True)
        click(160, 65)
        inspect(name, 9999, 556, 479520)
        click(270, 65)
        inspect(name, 0, 124, 0)
        move(350, 400)
        button(2, 1)
        time.sleep(.05)
        move(350, 300)
        button(2, 0)
        time.sleep(.65)
        click(270, 65)
        line = inspect(name, 1, 172, 0)
        if 'events=BEWBEMS ' not in line:
            raise RuntimeError(f'Incorrect drag lifecycle: {line}')
        move(500, 220)
        button(5, 1)
        button(5, 0)
        before = inspect(name, 2, 124, 96)
        for activity, color in [(1, 'cceadd'), (0, 'ffffff')]:
            click(600, 65)
            wait(f'screen={activity}')
            pixel = sp.check_output(['import', '-window', 'root', '-crop', '1x1+500+120', '-depth', '8', 'rgb:-'], env=env)
            if pixel.hex() != color:
                raise RuntimeError(f'Unexpected pixel for screen state {activity}: {pixel.hex()}')
        click(490, 65)
        time.sleep(.35)
        click(600, 65)
        wait('screen=2')
        def viewport(index):
            return sp.check_output(['magick', out/f'{name}-{index}.png', '-crop', '745x480+0+100', '+repage', '-depth', '8', 'rgb:-'])
        after = inspect(name, 3, 172, None if name.endswith('Variable') else 192)
        def remaining(line):
            y, end = map(int, re.search(r'y=(\d+) dom=\d+ max=(\d+)', line).groups())
            return end-y
        if name == 'FlashVariable':
            anchored = 'y=192 dom=192 ' in after and 'visible=2,3,4,5,6,7,8,9,10,11 ' in after
        else:
            anchored = remaining(before) == remaining(after)
        if not anchored or viewport(2) != viewport(3):
            raise RuntimeError(f'Prepend shifted visible rows: {before} -> {after}')
        if name == 'FlashVariable':
            click(380, 65)
        elif name != 'Variable':
            click(710, 65)
            time.sleep(.5)
            click(500, 124)
            animated = wait(f'A {name} hit=10001 y=48 dom=48 ')
            if 'events=BEWBEMSBEWA ' not in animated:
                raise RuntimeError(f'Animated completion missing: {animated}')
            click(380, 65)
    for line in log.read_text(errors='replace').splitlines():
        if re.match(r'^E\d{8} .* AnimatedNodes\.cpp:123\] C\+\+ Animated was setup without a way to update UI\. Animations will not work\.$', line):
            continue
        if 'error:' in line or re.match(r'^[EF]\d{8} ', line):
            raise RuntimeError(f'Unexpected runtime error in {log}: {line}')


with tempfile.TemporaryDirectory(prefix='unikit-lists-') as temp:
    project = Path(temp)
    for name in ('package.json', 'bun.lock', 'index.js'):
        shutil.copyfile(ROOT/'test/lists'/name, project/name)
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"Lists"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    os.environ.update(XDG_CONFIG_HOME=str(project/'private-config'), GSETTINGS_BACKEND='keyfile')
    for mode in sys.argv[1:] or ('dev', 'aot'):
        for schema, key, value in [('a11y.applications', 'screen-reader-enabled', mode == 'aot'),
                                   ('interface', 'enable-animations', mode != 'aot')]:
            sp.run(['gsettings', 'set', 'org.gnome.desktop.'+schema, key, str(value).lower()], check=True)
        expected_prefs = '1/1' if mode == 'aot' else '0/0'
        smoke(mode, str(project), 'FlashVariable', exercise)
