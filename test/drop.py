import ctypes as c
from pathlib import Path
import shutil
import subprocess as sp
import tempfile
import time
from smoke import ROOT, smoke


def exercise(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')
    lib.XDefaultRootWindow.restype = c.c_ulong
    root, child = c.c_ulong(lib.XDefaultRootWindow(conn)), c.c_ulong()
    coords = [c.c_int() for _ in range(5)]
    paths = [out/'sample one.txt', out/'한.txt']
    for path in paths:
        path.touch()
    uris = ''.join(path.as_uri()+'\r\n' for path in paths)

    def move(x, y):
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        lib.XSync(conn, 0)
        if not lib.XQueryPointer(conn, root, c.byref(root), c.byref(child), *(c.byref(i) for i in coords)) or not child.value:
            raise RuntimeError('No drop window')

    def wait(events):
        deadline = time.monotonic()+4
        while app.poll() is None and time.monotonic() < deadline:
            frames = [line for line in (out/'host.log').read_text(errors='replace').splitlines() if line.startswith('presented ')]
            if frames and frames[-1].endswith('Drop '+events):
                return
            time.sleep(.04)
        raise RuntimeError(f'Drop sequence {events} not observed at {out}')

    def offer(value, action, during):
        with sp.Popen([project/'peer', str(child.value), value], stdin=sp.PIPE, stdout=sp.PIPE, text=True, env=env) as peer:
            try:
                if peer.stdout.readline().strip() != 'offered':
                    raise RuntimeError('No Xdnd selection request')
                during()
                peer.communicate(action, timeout=4)
                if peer.returncode:
                    raise RuntimeError('Xdnd failed')
            finally:
                if peer.poll() is None:
                    peer.kill()

    move(115, 155)
    offer(uris, 'c', lambda: wait('EO'))
    wait('EOL')
    def cross():
        wait('EOLEO')
        move(100, 315)
        wait('EOLEOL')
        move(115, 155)
        wait('EOLEOLEO')
    offer(uris, 'd', cross)
    wait('EOLEOLEODL')
    offer('https://example.org/image.png\r\n', 'd', lambda: time.sleep(.15))
    offer(out.as_uri()+'\r\n', 'd', lambda: time.sleep(.15))
    offer((paths[0].as_uri()+'\r\n')*129, 'd', lambda: time.sleep(.15))
    move(100, 315)
    offer(uris, 'd', lambda: time.sleep(.15))
    time.sleep(.2)
    wait('EOLEOLEODL')
    move(115, 155)
    offer(uris, 'd', lambda: wait('EOLEOLEODLEOEO'))
    wait('EOLEOLEODLEOEODL')
    trace = (out/'host.log').read_text(errors='replace')
    if any(marker in trace for marker in ('sample%20one', 'sample one', '한.txt', '%ED%95%9C')):
        raise RuntimeError('File URI in host output')
    print('Xdnd selection, transformed coordinates, cancellation, two file URLs, scope, directory, count and remount OK')


with tempfile.TemporaryDirectory(prefix='unikit-drop-') as tmp:
    project = Path(tmp)
    for name in ('package.json', 'bun.lock', 'index.js'):
        shutil.copyfile(ROOT/'test/drop'/name, project/name)
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"Drop"}')
    sp.run(['clang', '-std=c17', '-Wall', '-Werror', ROOT/'test/drop/peer.c', '-lX11', '-o', project/'peer'], check=True)
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in ('dev', 'aot'):
        smoke(mode, str(project), 'Drop', exercise)
