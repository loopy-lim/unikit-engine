import ctypes as c
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import tempfile
import time
from smoke import ROOT, smoke


def setting(env, reduced):
    if env.get('GSETTINGS_BACKEND') != 'keyfile' or env.get('XDG_CONFIG_HOME') != str(project/'private-config'):
        raise RuntimeError('Refusing non-isolated GSettings access')
    sp.run(['gsettings', 'set', 'org.gnome.desktop.interface', 'enable-animations', 'false' if reduced else 'true'],
           env=env, check=True, capture_output=True, timeout=5)


def exercise(out, lib, conn, env, app):
    log = out/'host.log'
    xt = c.CDLL('libXtst.so.6')

    def wait(live, done):
        expected = f'startup={int(reduced)} live={int(live)} done={done}'
        end = time.monotonic() + 3
        states = []
        while app.poll() is None and time.monotonic() < end:
            states = re.findall(r'^presented 800x600 A Motion (.+)$', log.read_text(errors='replace'), re.M)
            if states and states[-1] == expected:
                print(expected, flush=True)
                return
            time.sleep(.03)
        raise RuntimeError(f'Motion expected {expected}, saw {states[-1:]} in {log}')

    def positions(name):
        image = out/f'{name}.png'
        sp.run(['import', '-window', 'root', image], env=env, check=True, timeout=5)
        pixels = sp.check_output(['magick', image, '-depth', '8', 'rgb:-'], timeout=5)
        starts = []
        for y in range(176, 500, 96):
            line = pixels[y*2400:(y+1)*2400]
            box = bytes.fromhex('14745a') * 96
            if line.count(box) != 1 or line.count(box[:3]) != 96:
                raise RuntimeError(f'Invalid motion track at {y} in {image}')
            starts.append(line.index(box)//3)
        return starts

    trace = log.read_text(errors='replace')
    if 'presented 800x600 !' in trace:
        if not reduced or '[Reanimated] Reduced motion setting is enabled' not in trace:
            raise RuntimeError(f'Unexpected LogBox notification: {log}')
        xt.XTestFakeMotionEvent(conn, -1, 678, 552, 0)
        for pressed in (1, 0):
            xt.XTestFakeButtonEvent(conn, 1, pressed, 0)
        lib.XSync(conn, 0)
    wait(reduced, 0)
    if positions('motion-initial') != [40]*4:
        raise RuntimeError(f'Invalid initial tracks: {log}')
    for step, target in enumerate((440, 40), 1):
        live = reduced if step == 1 else not reduced
        if step == 2:
            setting(env, live)
            wait(live, 4)
        xt.XTestFakeMotionEvent(conn, -1, 110, 90, 0)
        for pressed in (1, 0):
            xt.XTestFakeButtonEvent(conn, 1, pressed, 0)
        lib.XSync(conn, 0)
        time.sleep(.4)
        sample = positions(f'motion-mid-{step}')
        print('Default, System, Always, Never', sample, flush=True)
        a, b, always, never = sample
        follows_system = a == b == target if reduced else 40 < a < 440 and 40 < b < 440
        if always != target or not 40 < never < 440 or not follows_system:
            raise RuntimeError(f'Wrong reduction policy {sample} in {log}')
        wait(live, step * 4)
        if positions(f'motion-end-{step}') != [target]*4:
            raise RuntimeError(f'Unfinished tracks: {log}')
    trace = log.read_text(errors='replace')
    if 'Reanimated Fabric initialized' not in trace or any(s in trace for s in ('UI task:', 'JS pump:', 'Worklet callback failed:')):
        raise RuntimeError(f'Unexpected Reanimated runtime: {log}')


with tempfile.TemporaryDirectory(prefix='unikit-reduced-') as temp:
    project = Path(temp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(ROOT/'test/reanimated/babel.config.js', project/'babel.config.js')
    shutil.copyfile(Path(__file__).with_suffix('')/'index.js', project/'index.js')
    (project/'app.json').write_text('{"name":"MotionPreference"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    os.environ.update(GSETTINGS_BACKEND='keyfile', XDG_CONFIG_HOME=str(project/'private-config'))
    for mode in ('dev', 'aot'):
        for reduced in (True, False):
            setting(os.environ, reduced)
            smoke(mode, str(project), 'Motion', exercise)
            print(f'Reanimated reduced motion: startup={int(reduced)}, live event and overrides OK', flush=True)
