import ctypes as c
from functools import partial
from pathlib import Path
import shutil
import subprocess as sp
import tempfile
import time
from smoke import ROOT, smoke


def exercise(out, lib, conn, env, app, *, animated, held=False):
    xt = c.CDLL('libXtst.so.6')
    log = out/'host.log'
    first = 'Worklet round trip 1 result 9'
    second = 'Worklet round trip 2 result 10'
    queued = 'Worklet round trip queued'

    def click():
        xt.XTestFakeMotionEvent(conn, -1, 125, 130, 0)
        for pressed in (1, 0):
            xt.XTestFakeButtonEvent(conn, 1, pressed, 0)
        lib.XSync(conn, 0)

    def wait(label, count):
        end = time.monotonic() + 4
        while app.poll() is None and time.monotonic() < end:
            trace = log.read_text(errors='replace')
            if trace.count(label) == count:
                return trace
            time.sleep(.01)
        raise RuntimeError(f'Missing {label}: {log}')

    def closed():
        trace = log.read_text(errors='replace')
        trips = [line for line in trace.splitlines() if line.startswith('Worklet round trip ')]
        if trips != [queued, first, queued, second] or trace.find(second) > trace.find('Stopped epoch='):
            raise RuntimeError(f'Lost or late UI callback: {log}')
        if trace.count('Held shadow object') != 2:
            raise RuntimeError(f'Expected both RN callbacks to hold a Fabric node: {log}')
        if trace.count('UI global callback') != (2 if held else 0):
            raise RuntimeError(f'Unexpected UI callback lifetime: {log}')
        if 'UI task:' in trace or 'JS pump:' in trace or 'Worklets started' not in trace:
            raise RuntimeError(f'Unexpected Worklet lifecycle: {log}')
        if ('Reanimated Fabric initialized' in trace) != animated or ('TurboModule ReanimatedModule:' in trace) != animated:
            raise RuntimeError(f'Expected Reanimated={animated}: {log}')

    click()
    wait(first, 1)
    click()
    wait(queued, 2)
    time.sleep(.08)
    if 'Worklet round trip 2 result' in log.read_text(errors='replace'):
        raise RuntimeError(f'No outstanding work at close: {log}')
    return None, closed


with tempfile.TemporaryDirectory(prefix='unikit-worklet-shutdown-') as temp:
    project = Path(temp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(ROOT/'test/reanimated/babel.config.js', project/'babel.config.js')
    for name in ('index.js', 'animated.js'):
        shutil.copyfile(Path(__file__).with_suffix('')/name, project/name)
    (project/'app.json').write_text('{"name":"WorkletShutdown"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in ('dev', 'aot'):
        smoke(mode, str(project), 'Worklet shutdown', partial(exercise, animated=False))
        print('Worklets only: UI to RN to UI completed before retirement OK', flush=True)
        smoke(mode, str(project), 'Worklet shutdown', partial(exercise, animated=True),
              options=('--entry', 'animated.js', '--app', 'AnimatedShutdown'))
        print('Worklets shutdown: UI to RN to UI completed before retirement OK', flush=True)
    for animated in (False, True):
        entry, app = ('animated.js', 'HeldAnimatedShutdown') if animated else ('index.js', 'HeldShutdown')
        smoke('aot', str(project), 'Worklet shutdown', partial(exercise, animated=animated, held=True),
              options=('--entry', entry, '--app', app))
        print(f'AOT: UI global callback released at shutdown, Reanimated={animated} OK', flush=True)
