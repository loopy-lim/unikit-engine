import ctypes as c
import os
from pathlib import Path
import re
import select
import shutil
import signal
import subprocess as sp
import sys
import tempfile
import time
from contextlib import ExitStack, contextmanager
from smoke import ROOT, smoke

LIMIT = 1048576
MARK = 'UNIKIT-CLIP-EDGE'
FRAME = re.compile(r'^presented 800x600 Clipboard (.+) hook=(\d) #(\d+)$')


def exercise(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')
    log = out/'host.log'
    peer = [sys.executable, '-B', ROOT/'test/clipboard/peer.py']
    gtk = dict(env, GDK_BACKEND='x11', NO_AT_BRIDGE='1', HOME=str(out), XDG_CONFIG_HOME=str(out/'config'))
    hook = '1'

    def latest():
        frames = [m.groups() for m in map(FRAME.match, log.read_text(errors='replace').splitlines()) if m]
        return frames[-1] if frames else ('start', '0', '0')

    def press(y, *statuses, x=90):
        before = latest()
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        lib.XSync(conn, 0)
        for down in (1, 0):
            xt.XTestFakeButtonEvent(conn, 1, down, 0)
        lib.XSync(conn, 0)
        deadline = time.monotonic() + 5
        for status in statuses:
            while app.poll() is None and time.monotonic() < deadline:
                shown = latest()
                if shown[2] != before[2]:
                    break
                time.sleep(.05)
            else:
                raise RuntimeError(f'Clipboard {status} not observed, last frame {latest()[0]}: {log}')
            print(mode, f'{shown[0]} hook={shown[1]} #{shown[2]}', flush=True)
            if not re.fullmatch(status, shown[0]) or shown[1] != hook:
                raise RuntimeError(f'Expected Clipboard {status}, observed {shown[0]} hook={shown[1]}: {log}')
            before = shown

    def external():
        return sp.check_output(peer + ['read'], env=gtk, timeout=5).decode('utf-8')

    def stopped(process):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            with open(f'/proc/{process.pid}/stat') as stat:
                if stat.read().rsplit(')', 1)[1].split()[0] in ('T', 't'):
                    return
            time.sleep(.01)
        raise RuntimeError('Clipboard peer did not stop')

    @contextmanager
    def owner(name):
        process = sp.Popen(peer + ['own', name], env=gtk, stdout=sp.PIPE, text=True)
        try:
            if not select.select([process.stdout], [], [], 15)[0]:
                raise RuntimeError(f'Clipboard peer {name} not ready')
            ready = process.stdout.readline().split()
            if not ready or ready[0] != 'ready' or (name != 'small' and ready[1:] != [f'bytes={LIMIT + (name == "over")}']):
                raise RuntimeError(f'Clipboard peer {name} not ready: {ready}')
            yield process
        finally:
            process.send_signal(signal.SIGCONT)
            process.terminate()
            process.wait(timeout=5)

    press(95, 'sent')
    if external() != '한글😀\nline 2':
        raise RuntimeError('External clipboard read failed')
    with owner('small') as process:
        press(165, 'received')
        press(235, 'unchanged')
        process.send_signal(signal.SIGSTOP)
        try:
            stopped(process)
            press(515, 'stall pending', 'stall timer', r'stall timer>reject ticks=\d+')
        finally:
            process.send_signal(signal.SIGCONT)
        press(165, 'received')
        press(305, 'empty')
        if mode == 'aot':
            press(375, 'interoperable')
    for name, size, status in (('over', LIMIT + 1, 'limit-rejected'), ('exact', LIMIT, 'limit-exact')):
        with owner(name):
            held = external().encode('utf-8')
            if len(held) != size or not held.startswith(MARK.encode('utf-8')):
                raise RuntimeError(f'External clipboard holds {len(held)} bytes, expected {size}')
            press(445, status)
    @contextmanager
    def selection(name):
        process = sp.Popen([xpeer, env['DISPLAY'], name], env=env, stdout=sp.PIPE,
                           stderr=sp.DEVNULL if name == 'stall' else None)
        try:
            if not select.select([process.stdout], [], [], 5)[0] or process.stdout.readline() != b'ready\n':
                raise RuntimeError(f'Selection owner {name} not ready')
            yield process
        finally:
            process.terminate()
            process.wait(timeout=5)
            process.stdout.close()

    for name in ('latin', 'utf8', 'incr-latin', 'incr-utf8', 'invalid'):
        with selection(name):
            press(575, name.removeprefix('incr-'))
    blocked = lifetime.enter_context(selection('stall'))
    press(575, 'rejected-9', x=300)
    if not select.select([blocked.stdout], [], [], .5)[0] or blocked.stdout.readline() != b'requested\n':
        raise RuntimeError('Clipboard transfer not in flight at close')
    trace = log.read_text(errors='replace')
    if any(value in trace for value in ('한글😀', '가나다🙂', MARK, '🙂' * 8)):
        raise RuntimeError('Clipboard bytes appeared in diagnostics')


with tempfile.TemporaryDirectory(prefix='unikit-clipboard-') as temp:
    project = Path(temp)/'app'
    project.mkdir()
    os.environ['XDG_CACHE_HOME'] = str(Path(temp)/'cache')
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'test/lists'/name, project/name)
    shutil.copyfile(ROOT/'test/clipboard/index.js', project/'index.js')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"Exchange"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    xpeer = Path(temp)/'xpeer'
    sp.run(['clang', '-std=c17', '-Wall', '-Werror', ROOT/'test/clipboard/selection.c', '-lX11', '-o', xpeer], check=True)
    for mode in sys.argv[1:] or ('dev', 'aot'):
        with ExitStack() as lifetime:
            smoke(mode, str(project), 'Clipboard start', exercise)
