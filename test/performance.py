import ctypes as c
from functools import partial
from pathlib import Path
import re
import shutil
import subprocess as sp
import tempfile
import time
from smoke import ROOT, focus_window, restart_surface, smoke


def exercise(out, lib, conn, env, app, *, epochs):
    xt = c.CDLL('libXtst.so.6')
    log = out/'host.log'
    window = focus_window(lib, conn)

    def wait(marker, count):
        end = time.monotonic() + 6
        while app.poll() is None and time.monotonic() < end:
            if log.read_text(errors='replace').count(marker) == count:
                return
            time.sleep(.02)
        raise RuntimeError(f'Missing {marker} #{count}: {log}')

    def frame(label):
        image = out/f'timeline-{epoch}-{label}.png'
        deadline = time.monotonic() + 6
        while app.poll() is None and time.monotonic() < deadline:
            sp.run(['import', '-window', 'root', image], check=True, env=env, timeout=5)
            text = sp.check_output(['tesseract', image, 'stdout', '--psm', '11'], text=True,
                                   stderr=sp.DEVNULL, timeout=5)
            if f'Timeline {label}' in text and 'Run task' in text:
                return
            time.sleep(.04)
        raise RuntimeError(f'Unexpected timeline screen: {image}')

    for epoch in range(1, epochs + 1):
        if epoch > 1:
            restart_surface(lib, conn, app, log, epoch)
        frame('Ready')
        xt.XTestFakeMotionEvent(conn, -1, 100, 140, 0)
        for click, state in enumerate(('Observed', 'Disconnected'), 1):
            xt.XTestFakeButtonEvent(conn, 1, 1, 0)
            lib.XSync(conn, 0)
            wait('Timeline workload finished', (epoch - 1) * 2 + click)
            xt.XTestFakeButtonEvent(conn, 1, 0, 0)
            lib.XSync(conn, 0)
            frame(state)

    def closed():
        trace = log.read_text(errors='replace')
        markers = re.findall(r'^(?:Timeline workload finished|Stopped epoch=.+|JS queue closed .+)$', trace, re.M)
        expected = []
        for n in range(1, epochs + 1):
            expected.extend(['Timeline workload finished'] * 2 + [f'Stopped epoch={n} pending=0 retainedEmitters=0'])
        if markers != [*expected, 'JS queue closed abandoned=0']:
            raise RuntimeError(f'Unexpected timeline lifetime: {log}')
        if trace.count('TurboModule NativePerformanceCxx: installed') != 1 or any(s in trace for s in (
                'Timeline invalid', 'JS pump:', 'RN exception')):
            raise RuntimeError(f'Unexpected performance module: {log}')

    return window, closed


with tempfile.TemporaryDirectory(prefix='unikit-performance-') as temp:
    project = Path(temp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(Path(__file__).with_suffix('')/'index.js', project/'index.js')
    (project/'app.json').write_text('{"name":"Timeline"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in ('dev', 'aot', 'run', 'standalone'):
        epochs = 3 if mode == 'standalone' else 1
        smoke(mode, str(project), 'Timeline Ready', partial(exercise, epochs=epochs))
        print(mode, 'PerformanceObserver: event counts, processing, long task, buffered records and disconnect OK', flush=True)
