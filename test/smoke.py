import ctypes as c
import hashlib
import json
import os
import shutil
import signal
import subprocess as sp
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def close(lib, conn, target=None):
    class Message(c.Structure):
        _fields_ = [('kind', c.c_int), ('serial', c.c_ulong), ('send', c.c_int), ('display', c.c_void_p),
                    ('window', c.c_ulong), ('atom', c.c_ulong), ('format', c.c_int), ('data', c.c_long * 5)]

    lib.XDefaultRootWindow.restype = lib.XInternAtom.restype = c.c_ulong
    root = c.c_ulong(lib.XDefaultRootWindow(conn))
    parent = c.c_ulong()
    children = c.POINTER(c.c_ulong)()
    count = c.c_uint()
    if not lib.XQueryTree(conn, root, c.byref(root), c.byref(parent), c.byref(children), c.byref(count)):
        raise RuntimeError('Cannot find application window')
    for i in range(count.value):
        if target is not None and children[i] != target:
            continue
        window = c.c_ulong(children[i])
        event = Message(33, 0, 1, conn, window, lib.XInternAtom(conn, b'WM_PROTOCOLS', 0), 32)
        event.data[0] = lib.XInternAtom(conn, b'WM_DELETE_WINDOW', 0)
        lib.XSendEvent(conn, window, 0, 0, c.byref(event))
    lib.XFree(children)
    lib.XSync(conn, 0)


def focus_window(lib, conn):
    lib.XDefaultRootWindow.restype = c.c_ulong
    root, child = c.c_ulong(lib.XDefaultRootWindow(conn)), c.c_ulong()
    coords = [c.c_int() for _ in range(5)]
    if not lib.XQueryPointer(conn, root, c.byref(root), c.byref(child), *(c.byref(i) for i in coords)) or not child.value:
        raise RuntimeError('Missing app window')
    lib.XSetInputFocus(conn, child, 2, 0)
    lib.XSync(conn, 0)
    return child.value


def restart_surface(lib, conn, app, log, epoch):
    xt = c.CDLL('libXtst.so.6')
    f5 = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(b'F5'))
    for pressed in (1, 0):
        xt.XTestFakeKeyEvent(conn, f5, pressed, 0)
    lib.XSync(conn, 0)
    deadline = time.monotonic() + 4
    while app.poll() is None and time.monotonic() < deadline:
        if f'Fabric epoch={epoch} tx=1 ' in log.read_text(errors='replace'):
            return
        time.sleep(.025)
    raise RuntimeError(f'No F5 mount for epoch {epoch}: {log}')


@contextmanager
def virtual_display(out, screen='800x600x24'):
    xvfb = os.environ.get('XVFB') or shutil.which('Xvfb')
    if not xvfb:
        raise RuntimeError('Install Xvfb or set XVFB to its executable path')
    read, write = os.pipe()
    with os.fdopen(read) as channel:
        with os.fdopen(write, 'wb'), (out/'xvfb.log').open('a') as errors:
            args = [xvfb, '-displayfd', str(write), '-screen', '0', screen, '-nolisten', 'tcp', '-extension', 'GLX']
            server = sp.Popen(args, pass_fds=[write], stdout=errors, stderr=errors)
        try:
            display = channel.readline().strip()
            if not display.isdecimal():
                raise RuntimeError(f'Xvfb did not provide a display: {out}/xvfb.log')
            yield f':{display}'
        finally:
            server.terminate()
            try:
                server.wait(timeout=5)
            except sp.TimeoutExpired:
                server.kill()
                server.wait()
                raise


def smoke(command, project, expected, interact=None, *, screen='800x600x24', options=(), standalone_env=None):
    labels = (expected,) if isinstance(expected, str) else expected

    def match(text):
        folded = text.casefold()
        return next((label for label in labels if label.casefold() in folded), None)

    out = Path(tempfile.mkdtemp(prefix='unikit-desktop-'))
    print(out, flush=True)
    with virtual_display(out, screen) as display:
        env = dict(os.environ, DISPLAY=display, XDG_DATA_HOME=str(out/'data'))
        env.pop('WAYLAND_DISPLAY', None)
        env.pop('WAYLAND_SOCKET', None)
        env.pop('FB_DRM_DEVICE', None)
        env['UNIKIT_DESKTOP_TRACE_FIXTURE'] = '1' if interact else '0'
        if env.get('GSETTINGS_BACKEND') != 'keyfile':
            env['GSETTINGS_BACKEND'] = 'memory'
        lib = c.CDLL('libX11.so.6')
        lib.XOpenDisplay.restype = c.c_void_p
        conn = c.c_void_p(lib.XOpenDisplay(env['DISPLAY'].encode()))
        if not conn.value:
            raise RuntimeError('XOpenDisplay failed')
        log = out/'host.log'
        args = [ROOT/'bin/unikit-desktop.mjs', 'run', project]
        if command in ('dev', 'aot'):
            args = ['bun', 'run', 'desktop', project]
            if command == 'aot':
                args.append('--aot')
        args.extend(options)
        if command == 'standalone':
            env = {k: v for k, v in env.items() if not k.startswith('FB_')}
            info = json.loads(sp.check_output([ROOT/'bin/unikit-desktop.mjs', 'doctor', project, *options], env=env))
            cache = Path(info['cache']).resolve()
            build = Path(json.loads((cache/'latest.json').read_text())).resolve()
            build.relative_to(cache)
            manifest = json.loads((build/'manifest.json').read_text())
            if manifest['app'] != info['app'] or manifest['entry'] != info['entry']:
                raise RuntimeError('Unexpected standalone application')
            for path, key in ((Path(info['host']), 'hostHash'), (build/'app.aot', 'aot')):
                with path.open('rb') as artifact:
                    if hashlib.file_digest(artifact, 'sha256').hexdigest() != manifest[key]:
                        raise RuntimeError(f'Stale standalone {key}')
            if standalone_env:
                env.update(standalone_env)
            env.update(FB_APP=info['app'], FB_BUNDLE_PATH=str(build/'app.bundle.js'), FB_STORAGE_PATH=str(out/'storage.sqlite'))
            args = [info['host'], f'--aot-program-file={build}/app.aot']
        with log.open('w') as output:
            app = sp.Popen(args, cwd=project if command == 'standalone' else ROOT, env=env, stdout=output, stderr=output, start_new_session=True)
            try:
                deadline = time.monotonic() + 45
                while app.poll() is None and time.monotonic() < deadline:
                    if 'presented 800x600' in log.read_text(errors='replace'):
                        sp.run(['import', '-window', 'root', out/'screen.png'], check=True, env=env, timeout=5)
                        ocr = ['tesseract', out/'screen.png', 'stdout', '--psm', '11']
                        text = sp.check_output(ocr, stderr=sp.DEVNULL, text=True, timeout=5)
                        matched = match(text)
                        if not matched:
                            enlarged = sp.check_output(['magick', out/'screen.png', '-resize', '200%', 'png:-'], timeout=5)
                            text = sp.check_output(['tesseract', 'stdin', 'stdout', '--psm', '11'], input=enlarged,
                                                   stderr=sp.DEVNULL, timeout=5).decode()
                            matched = match(text)
                        (out/'screen.txt').write_text(text)
                        if matched:
                            break
                    time.sleep(.15)
                else:
                    raise RuntimeError(f'{expected} not seen: {log}')
                target, after_close = (interact(out, lib, conn, env, app) if interact else None) or (None, None)
                close(lib, conn, target)
                status = app.wait(timeout=8)
                if after_close:
                    after_close()
                trace = log.read_text(errors='replace')
                required = ('Stopped epoch=1 pending=0 retainedEmitters=0', 'Detached callbacks=0 modules=0',
                            'JS queue closed abandoned=0', 'Native module binding released', 'RN host status=0')
                if command == 'dev' and ('Metro HMR ready pid=' not in trace or 'Built ' in trace):
                    raise RuntimeError(f'Unexpected development path: {log}')
                if command == 'aot' and ('Built ' not in trace or 'Metro HMR ready pid=' in trace):
                    raise RuntimeError(f'Unexpected AOT path: {log}')
                if not interact and any(line.startswith('presented 800x600 ') for line in trace.splitlines()):
                    raise RuntimeError('App text in default presentation trace')
                if status or any(item not in trace for item in required) or 'RN exception fatal=1' in trace:
                    raise RuntimeError(f'Shutdown failed: {log}')
                print(command, project, matched, 'OK')
            finally:
                if app.poll() is None:
                    os.killpg(app.pid, signal.SIGKILL)
                    app.wait()
        lib.XCloseDisplay(conn)
    return text


if __name__ == '__main__':
    if len(sys.argv) != 4 or sys.argv[1] not in ('dev', 'aot', 'run') or not sys.argv[3]:
        sys.exit('smoke.py dev|aot|run PROJECT EXPECTED_TEXT')
    smoke(sys.argv[1], str(Path(sys.argv[2]).resolve()), sys.argv[3])
