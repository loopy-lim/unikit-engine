import ctypes as c
from functools import partial
from pathlib import Path
import re
import shutil
import subprocess as sp
import tempfile
import time
from smoke import ROOT, focus_window, restart_surface, smoke


def exercise(out, lib, conn, env, app, *, restart=False):
    xt = c.CDLL('libXtst.so.6')
    log = out/'host.log'

    def click(x=126):
        xt.XTestFakeMotionEvent(conn, -1, x, 110, 0)
        for pressed in (1, 0):
            xt.XTestFakeButtonEvent(conn, 1, pressed, 0)
        lib.XSync(conn, 0)

    def sample(name):
        image = out/f'{name}.png'
        sp.run(['import', '-window', 'root', image], env=env, timeout=5, check=True)
        data = sp.check_output(['magick', image, '-crop', '800x1+0+245', '-depth', '8', 'rgb:-'], timeout=5)
        if len(data) != 2400:
            raise RuntimeError(f'Invalid pixels in {image}')
        box = bytes.fromhex('14745a')
        return data.find(box)//3, data.count(box)

    def animate(name, finish, duration):
        click()
        end = time.monotonic() + duration
        seen = []
        while app.poll() is None and time.monotonic() < end:
            frame = sample(f'{name}-{len(seen)}')
            if not seen or frame != seen[-1]:
                seen.append(frame)
            time.sleep(.03)
        print(name, seen, flush=True)
        if len(seen) < 4 or seen[-1] != finish:
            raise RuntimeError(f'No completed native {name} animation: {log}')
        return seen

    trace = log.read_text(errors='replace')
    if not all(s in trace for s in ('Worklets Hermes created', 'Worklets started', 'Reanimated Fabric initialized')):
        raise RuntimeError(f'Native UI runtime did not initialize: {log}')
    if sample('initial') != (40, 128):
        raise RuntimeError(f'Initial frame not rendered: {log}')
    if restart:
        if 'TurboModule NativeAnimatedModule: installed' in trace:
            raise RuntimeError(f'Unexpected native Animated in standalone host: {log}')
        click()
        time.sleep(.25)
        x, width = sample('restart-in-flight')
        if not 40 < x < 440 or width != 128:
            raise RuntimeError(f'No animation before F5: {log}')
        window = focus_window(lib, conn)
        for epoch in (2, 3):
            restart_surface(lib, conn, app, log, epoch)
            time.sleep(.15)
            if sample(f'restart-{epoch}') != (40, 128):
                raise RuntimeError(f'Stale position after F5: {log}')
            motion = animate(f'fresh-{epoch}', (440, 128), 1.4)
            if motion != sorted(motion) or any(width != 128 for _, width in motion):
                raise RuntimeError(f'Wrong trajectory after F5: {log}')

        def closed():
            trace = log.read_text(errors='replace')
            stops = re.findall(r'^Stopped epoch=(\d+) pending=0 retainedEmitters=0$', trace, re.M)
            if stops != ['1', '2', '3'] or trace.count('Reanimated Fabric initialized') != 1:
                raise RuntimeError(f'Unclean Reanimated restart: {log}')
        return window, closed
    click(370)
    time.sleep(.2)
    marker = log.stat().st_size
    time.sleep(.5)
    during = log.read_bytes()[marker:]
    click(570)
    deadline = time.monotonic() + 3
    while app.poll() is None and time.monotonic() < deadline:
        counts = re.findall(rb'^presented 800x600 A Animation step=0 frames=(\d+)', log.read_bytes(), re.M)
        if counts and int(counts[-1]) > 2:
            break
        time.sleep(.04)
    else:
        raise RuntimeError(f'No active frame callback: {log}')
    if b'presented 800x600' in during or b'mutations=0 ' in during:
        raise RuntimeError(f'Unchanged scene repainted during frame callbacks: {log}')
    print('Nonvisual Reanimated frame callbacks without empty mounts OK', flush=True)
    motion = animate('timing', (440, 128), 1.4)
    if sorted(motion) != motion or any(width != 128 for x, width in motion):
        raise RuntimeError(f'Wrong trajectory: {log}')
    spring = animate('shrink', (440, 8), 3.2)
    if min(width for x, width in spring) >= 8 or any(x != 440 for x, width in spring if width):
        raise RuntimeError(f'No spring overshoot: {log}')
    marker = log.stat().st_size
    time.sleep(.4)
    if 'presented 800x600' in log.read_bytes()[marker:].decode(errors='replace'):
        raise RuntimeError(f'Unexpected idle frames: {log}')
    click()
    time.sleep(.35)
    x, width = sample('closing-move')
    if not 40 < x < 440 or width != 8:
        raise RuntimeError(f'Expected motion before close: {log}')
    if any(s in log.read_text(errors='replace') for s in ('REA_TICK ', 'X11_BUFFER ', 'SLIDE ')):
        raise RuntimeError(f'Unexpected frame probe: {log}')


with tempfile.TemporaryDirectory(prefix='unikit-live-') as temp:
    project = Path(temp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(ROOT/'test/reanimated/babel.config.js', project/'babel.config.js')
    shutil.copyfile(Path(__file__).with_suffix('')/'index.js', project/'index.js')
    (project/'app.json').write_text('{"name":"AnimatedLive"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in ('dev', 'aot'):
        smoke(mode, str(project), 'Animation', exercise)
        print('Reanimated ordinary window: timing, spring, idle and close during motion OK', flush=True)
    smoke('standalone', str(project), 'Animation', partial(exercise, restart=True))
    print('Reanimated standalone AOT: F5 during motion and after completion, fresh animations OK', flush=True)
