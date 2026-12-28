import ctypes as c
import os
import shutil
import signal
import subprocess as sp
import tempfile
import time
from pathlib import Path
from smoke import ROOT, close, virtual_display


def run(project, out, mode, initial):
    with virtual_display(out, '2160x1620x24') as display:
        env = dict(os.environ, DISPLAY=display, XDG_DATA_HOME=str(out/'data'),
                   XDG_CACHE_HOME=str(out/'cache'), UNIKIT_DESKTOP_TRACE_FIXTURE='1')
        for name in ('WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'WINIT_X11_SCALE_FACTOR', 'WINIT_HIDPI_FACTOR', 'XMODIFIERS', 'FB_DRM_DEVICE'):
            env.pop(name, None)
        lib, xt = c.CDLL('libX11.so.6'), c.CDLL('libXtst.so.6')
        lib.XOpenDisplay.restype = c.c_void_p
        conn = c.c_void_p(lib.XOpenDisplay(env['DISPLAY'].encode()))
        if not conn.value:
            raise RuntimeError('XOpenDisplay failed')
        lib.XDefaultRootWindow.restype = c.c_ulong
        root = c.c_ulong(lib.XDefaultRootWindow(conn))
        def dpi(scale):
            value = f'Xft.dpi:\t{96 * scale:g}\n'.encode()
            lib.XChangeProperty(conn, root, 23, 31, 8, 0, value, len(value))
            lib.XSync(conn, 0)
        dpi(initial)
        log = out/f'{mode}.log'
        cmd = [ROOT/'bin/unikit-desktop.mjs', 'dev', project]
        if mode == 'aot':
            cmd.append('--aot')
        with log.open('w') as output:
            app = sp.Popen(cmd, cwd=ROOT, env=env, stdout=output, stderr=output, start_new_session=True)
            try:
                def wait(w, h, scale, hits, label, since=0):
                    width, height = int(w*scale), int(h*scale)
                    text = (f'presented {width}x{height} {w}x{h} @{scale:g} pixel={scale:g} '
                            f'screen={2160/scale:g}x{1620/scale:g} start=800x600@{initial:g} hits={hits} layout={w}x{h}')
                    deadline = time.monotonic() + (55 if not since else 9)
                    while app.poll() is None and time.monotonic() < deadline:
                        if text in log.read_text(errors='replace')[since:]:
                            break
                        time.sleep(.05)
                    else:
                        raise RuntimeError(f'Missing {text}: {log}')
                    if since and label:
                        frames = [line for line in log.read_text(errors='replace')[since:].splitlines()
                                  if line.startswith(f'presented {width}x{height} ')]
                        if not frames or frames[0] != text:
                            raise RuntimeError(f'Stale first frame: {frames[:2]}')
                    print(mode, text, flush=True)
                    if not label:
                        return
                    img = out/f'{mode}-{label}.png'
                    sp.run(['import', '-window', 'root', '-crop', f'{width}x{height}+0+0', img], env=env, check=True, timeout=5)
                    pixels = sp.check_output(['magick', img, '-depth', '8', 'rgb:-'])
                    if len(pixels) != width*height*3:
                        raise RuntimeError('Wrong raster size')
                    def check(x, y, color):
                        i = 3*(int(y)*width+int(x))
                        if pixels[i:i+3].hex() != color:
                            raise RuntimeError(f'{img} at {x},{y}: {pixels[i:i+3].hex()} not {color}')
                    check(width/2-2, 132*scale, 'ff9900')
                    check(width/2+2, 132*scale, '123456')
                    for edge in (width-112*scale, width-16*scale):
                        sign = 1 if edge < width-64*scale else -1
                        check(edge+sign*2, height-48*scale, '00cc88')
                        check(edge-sign*2, height-48*scale, '123456')
                wait(800, 600, initial, 0, 'initial')
                parent, windows, count = c.c_ulong(), c.POINTER(c.c_ulong)(), c.c_uint()
                if not lib.XQueryTree(conn, root, c.byref(root), c.byref(parent), c.byref(windows), c.byref(count)):
                    raise RuntimeError('No window')
                window = c.c_ulong(windows[count.value-1])
                lib.XFree(windows)
                def mark():
                    return len(log.read_text(errors='replace'))
                def resize(w, h):
                    lib.XResizeWindow(conn, window, w, h)
                    lib.XSync(conn, 0)
                def move(w, h, scale):
                    xt.XTestFakeMotionEvent(conn, -1, int((w-64)*scale), int((h-48)*scale), 0)
                    lib.XSync(conn, 0)
                def click():
                    for down in (1, 0):
                        xt.XTestFakeButtonEvent(conn, 1, down, 0)
                        lib.XSync(conn, 0)
                        time.sleep(.06)
                pos = mark()
                resize(int(960*initial), int(480*initial))
                wait(960, 480, initial, 0, 'wide', pos)
                pos = mark()
                move(960, 480, initial)
                click()
                wait(960, 480, initial, 1, None, pos)
                pos = mark()
                dpi(1.5)
                wait(960, 480, 1.5, 1, 'fractional', pos)
                pos = mark()
                move(640, 720, 1.5)
                for i in range(36):
                    lib.XResizeWindow(conn, window, 1100-i*6, 630+i*3)
                resize(960, 1080)
                wait(640, 720, 1.5, 1, 'tall', pos)
                pos = mark()
                move(640, 720, 1.5)
                xt.XTestFakeButtonEvent(conn, 1, 1, 0)
                lib.XSync(conn, 0)
                time.sleep(.1)
                resize(972, 1092)
                wait(648, 728, 1.5, 1, 'captured', pos)
                xt.XTestFakeButtonEvent(conn, 1, 0, 0)
                lib.XSync(conn, 0)
                time.sleep(.1)
                pos = mark()
                resize(960, 1080)
                wait(640, 720, 1.5, 1, 'restored', pos)
                pos = mark()
                click()
                wait(640, 720, 1.5, 2, None, pos)
                pos = mark()
                dpi(1)
                wait(640, 720, 1, 2, 'normal', pos)
                resize(820, 580)
                close(lib, conn)
                status = app.wait(timeout=10)
                trace = log.read_text(errors='replace')
                if status or trace.count('Running "Viewport"') != 1 or not all(s in trace for s in (
                    'pending=0 retainedEmitters=0', 'Detached callbacks=0 modules=0', 'JS queue closed abandoned=0', 'RN host status=0')):
                    raise RuntimeError(f'Shutdown failed: {log}')
            finally:
                if app.poll() is None:
                    os.killpg(app.pid, signal.SIGKILL)
                    app.wait()
        if mode == 'aot':
            lib.XSelectInput(conn, root, 1 << 19)
            lib.XSync(conn, 0)
            quick = out/'early-close.log'
            with quick.open('w') as output:
                app = sp.Popen([ROOT/'bin/unikit-desktop.mjs', 'run', project], cwd=ROOT, env=env,
                               stdout=output, stderr=output, start_new_session=True)
                try:
                    event = (c.c_long * 24)()
                    deadline = time.monotonic() + 15
                    while app.poll() is None and time.monotonic() < deadline:
                        if lib.XCheckTypedEvent(conn, 19, c.byref(event)):
                            close(lib, conn)
                            break
                        time.sleep(.001)
                    if app.wait(timeout=8) or 'RN host status=0' not in quick.read_text(errors='replace'):
                        raise RuntimeError(f'Early close failed: {quick}')
                finally:
                    if app.poll() is None:
                        os.killpg(app.pid, signal.SIGKILL)
                        app.wait()
        lib.XCloseDisplay(conn)


out = Path(tempfile.mkdtemp(prefix='unikit-viewport-'))
print(out, flush=True)
workspace = tempfile.TemporaryDirectory(prefix='unikit-viewport-app-')
project = Path(workspace.name)
for name in ('package.json', 'bun.lock'):
    shutil.copyfile(ROOT/'runtime/js'/name, project/name)
shutil.copyfile(ROOT/'test/viewport/index.js', project/'index.js')
(project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
(project/'app.json').write_text('{"name":"Viewport"}')
sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
with workspace:
    run(project, out, 'dev', 1)
    run(project, out, 'aot', 2)
