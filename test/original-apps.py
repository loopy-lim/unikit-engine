import ctypes as c
import hashlib
import os
from pathlib import Path
import subprocess as sp
import sys
import tempfile
import time
import traceback

from smoke import ROOT, smoke


def verify(project, expected, template=False):
    files = ['App.tsx', 'app.json', 'index.js']
    if not template:
        files.extend(['babel.config.js', 'metro.config.js', 'package.json', 'package-lock.json'])
        files.extend(p.relative_to(project).as_posix() for p in (project/'src').rglob('*') if p.is_file())
    digest = hashlib.sha256()
    for name in sorted(files):
        path = project/name
        if path.is_symlink() or not path.resolve().is_relative_to(project):
            raise RuntimeError(f'Unexpected source path: {path}')
        digest.update(f'{hashlib.sha256(path.read_bytes()).hexdigest()}  {name}\n'.encode())
    if digest.hexdigest() != expected:
        raise RuntimeError(f'Original inputs changed: {project}')
    print(project.name, len(files), 'original inputs verified', flush=True)


def exercise_rider(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')

    def click(x, y, button=1, count=1):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        for _ in range(count):
            for down in (1, 0):
                xt.XTestFakeButtonEvent(conn, button, down, 0)
        lib.XSync(conn, 0)
        time.sleep(.3)

    def key(*names):
        for down in (1, 0):
            for name in names if down else reversed(names):
                code = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(name.encode()))
                xt.XTestFakeKeyEvent(conn, code, down, 0)
            lib.XSync(conn, 0)
        time.sleep(.15)

    def field(name):
        path = out/f'{name}.png'
        sp.run(['import', '-window', 'root', path], env=env, check=True, timeout=5)
        return sp.check_output(['magick', path, '-crop', '540x28+80+292', '-depth', '8', 'rgb:-'], timeout=5)

    time.sleep(1.2)
    click(400, 400, 5, 6)
    before = field('before')
    lib.XDefaultRootWindow.restype = c.c_ulong
    root, child = c.c_ulong(lib.XDefaultRootWindow(conn)), c.c_ulong()
    coords = [c.c_int() for _ in range(5)]
    if not lib.XQueryPointer(conn, root, c.byref(root), c.byref(child), *(c.byref(i) for i in coords)) or not child.value:
        raise RuntimeError('RiderApp window not found')
    lib.XSetInputFocus(conn, child, 2, 0)
    click(120, 305)
    key('Control_L', 'a')
    selected = field('selection')
    key('Control_L', 'x')
    empty = field('empty')
    key('Control_L', 'v')
    key('Return')
    if len({before, selected, empty}) != 3 or before != field('after'):
        raise RuntimeError(f'RiderApp destination field did not restore: {out}')
    trace = (out/'host.log').read_text(errors='replace')
    events = ['Edit phase=2 count=1 cursor=0', 'Edit phase=2 count=2 cursor=13', 'Edit phase=4']
    for event in events:
        _, match, trace = trace.partition(event)
        if not match:
            raise RuntimeError(f'Missing RiderApp edit: {event}')

    def find_label(name, label):
        image = out/f'{name}.png'
        deadline = time.monotonic() + 6
        while app.poll() is None and time.monotonic() < deadline:
            sp.run(['import', '-window', 'root', image], env=env, check=True, timeout=5)
            text = sp.check_output(['tesseract', image, 'stdout', '--psm', '11', 'tsv'],
                                   stderr=sp.DEVNULL, text=True, timeout=5)
            words = [line.split('\t') for line in text.splitlines() if line.startswith('5\t')]
            for i, row in enumerate(words):
                if ' '.join(word[-1] for word in words[i:i+len(label.split())]) == label:
                    x, y, width, height = map(int, row[6:10])
                    return x + width//2, y + height//2
            time.sleep(.1)
        raise RuntimeError(f'RiderApp missing {label}: {image}')

    click(300, 567)
    click(*find_label('activity', 'Upcoming'))
    find_label('upcoming', 'JFK Airport')
    print('RiderApp: Activity → Upcoming rides → JFK Airport OK', flush=True)


def check_cbu():
    url = 'https://cbu.uz/ru/arkhiv-kursov-valyut/json/'
    probe = sp.run(['curl', '-q', '-sS', '--connect-timeout', '8', '--max-time', '12', '-o', os.devnull,
                    '-w', '%{http_code}', url], stdout=sp.PIPE, text=True, timeout=15)
    status = probe.stdout
    print(f'CBU probe: curl={probe.returncode} HTTP={status}', flush=True)
    if probe.returncode in (6, 7, 28) and status == '000':
        return 'BLOCKED'
    if not probe.returncode and (status in ('408', '429') or status.startswith('5')):
        return 'BLOCKED'
    raise RuntimeError('US Dollar not seen; CBU unavailability not confirmed')


def check_apps():
    apps = [('HelloWorld', hello, 'Welcome to React Native'), ('RiderApp', rider, 'Current location'),
            ('UzRatesApp', rates, ('US Dollar', 'Rates unavailable'))]
    launched = 0
    results = []
    for name, project, expected in apps:
        launch = 'FAIL'
        try:
            text = smoke('dev', str(project), expected).casefold()
            offline = project == rates and 'us dollar' not in text
            if offline and ('exchange rates' not in text or 'retry' not in text):
                raise RuntimeError('Incomplete UzRatesApp error screen')
            launch = 'PASS'
            launched += 1
            result = 'PASS'
            if project == hello:
                sp.run([sys.executable, '-B', ROOT/'test/template-resize.py', hello], check=True)
                sp.run([sys.executable, '-B', ROOT/'test/disconnect.py', hello], check=True)
                for mode in ('aot', 'run'):
                    smoke(mode, str(hello), 'Welcome to React Native')
            elif project == rider:
                smoke('dev', str(rider), 'Current location', exercise_rider)
            elif offline:
                result = check_cbu()
        except (RuntimeError, OSError, sp.SubprocessError):
            traceback.print_exc()
            result = 'FAIL'
        results.append(result)
        print(f'{name} launch={launch} scenario={result}', flush=True)
    return launched, results


if len(sys.argv) != 4:
    sys.exit('original-apps.py HELLO RIDER RATES')
hello, rider, rates = (Path(arg).resolve(strict=True) for arg in sys.argv[1:])


def verify_apps():
    verify(hello, 'a20347bf7e524cf04f859672c77eb96e2876d97262694416e6d0f9570f00f65b', template=True)
    verify(rider, '5c8d72afcb9d09288f03a46536c3078ab7ddc09b90f0de50436817e084e4722b')
    verify(rates, '2856afa8ebe6edb383c7e4f83e33e89c0293c38138d5076ef293d757a6492679')


verify_apps()
for name in ('DISPLAY', 'WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'FB_DRM_DEVICE', 'UNIKIT_DESKTOP_HOST'):
    os.environ.pop(name, None)
base = ROOT/'.build/test-tmp'
base.mkdir(parents=True, exist_ok=True)
tempfile.tempdir = str(base)
with tempfile.TemporaryDirectory(prefix='unikit-original-', dir=base) as temp:
    os.environ.update(TMPDIR=str(base), GSETTINGS_BACKEND='memory', XDG_CONFIG_HOME=temp+'/config',
                      XDG_CACHE_HOME=temp+'/cache', XDG_DATA_HOME=temp+'/data')
    try:
        launched, results = check_apps()
    finally:
        verify_apps()
print(f'LAUNCH {launched}/{len(results)}')
print('SCENARIOS', *(f'{status}={results.count(status)}' for status in ('PASS', 'BLOCKED', 'FAIL')))
if 'FAIL' in results:
    print('APPS_FAILED')
    sys.exit(1)
if 'BLOCKED' in results:
    print('APPS_BLOCKED')
    sys.exit(2)
print('APPS_OK')
