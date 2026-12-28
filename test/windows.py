import ctypes as c
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import tempfile
import time
from disconnect import disconnect
from metro_notice import notice_frame
from smoke import ROOT, close, smoke


def exercise(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')
    lib.XDefaultRootWindow.restype = c.c_ulong
    root = c.c_ulong(lib.XDefaultRootWindow(conn))
    log = out / 'host.log'
    colors = ['2848a2', 'ab3425', '84249c', '22651b']
    left = (20, 40, 620, 480)
    right = (740, 40, 760, 560)

    def trace():
        return log.read_text(errors='replace')

    def wait(label, probe):
        deadline = time.monotonic() + 18
        while app.poll() is None and time.monotonic() < deadline:
            result = probe()
            if result:
                return result
            time.sleep(.075)
        raise RuntimeError(f'Missing {mode} {label}: {log}')

    def windows():
        parent, children, count = c.c_ulong(), c.POINTER(c.c_ulong)(), c.c_uint()
        if not lib.XQueryTree(conn, root, c.byref(root), c.byref(parent), c.byref(children), c.byref(count)):
            raise RuntimeError('Unable to enumerate test windows')
        targets = set()
        try:
            for i in range(count.value):
                name = c.c_char_p()
                if lib.XFetchName(conn, c.c_ulong(children[i]), c.byref(name)):
                    if name.value == b'UniKit Desktop':
                        targets.add(children[i])
                    lib.XFree(name)
        finally:
            lib.XFree(children)
        return targets

    def focus(window):
        lib.XSetInputFocus(conn, c.c_ulong(window), 2, 0)
        lib.XSync(conn, 0)

    def place(window, rect):
        lib.XMoveResizeWindow(conn, c.c_ulong(window), *rect)
        lib.XSync(conn, 0)

    def press(window, rect):
        focus(window)
        x, y, w, h = rect
        xt.XTestFakeMotionEvent(conn, -1, x + w - 90, y + h - 55, 0)
        for down in (1, 0):
            xt.XTestFakeButtonEvent(conn, 1, down, 0)
            lib.XSync(conn, 0)
            time.sleep(.06)

    def frame(label, counts, active, background='dce9fb'):
        def matches():
            rgb = sp.check_output(['import', '-window', 'root', '-depth', '8', 'rgb:-'], env=env, timeout=5)
            def pixel(x, y):
                i = 3 * (1600*y + x)
                return rgb[i:i+3].hex()
            for i, ((x, y, w, h), count) in enumerate(zip((left, right), counts)):
                if count is None:
                    continue
                if count == 'notice':
                    if pixel(x+12, y+10) != ('11493c' if active == i else '404955'):
                        return False
                    if pixel(x+w-155, y+h-30) != '7f8a9a' or pixel(x+w-30, y+h-100) != '7f8a9a':
                        return False
                    if not notice_frame(rgb, 1600, x, y, w, h):
                        return False
                    continue
                if pixel(x+12, y+10) != ('147350' if active == i else '6a737e'):
                    return False
                if pixel(x+w-30, y+h-30) != colors[count] or pixel(x+w-155, y+h-30) != background:
                    return False
                if pixel(x+w-30, y+h-100) != background or pixel(x+w+1, y+h-30) != '000000':
                    return False
            sp.run(['magick', '-size', '1600x720', '-depth', '8', 'rgb:-', out/f'windows-{label}.png'], input=rgb, check=True)
            return True
        wait(label, matches)

    def ready():
        text = trace()
        if text.count('Running "WindowsTest"') < 2 or (mode == 'dev' and text.count('Metro HMR ready pid=') < 2):
            return False
        ids = windows()
        return sorted(ids) if len(ids) == 2 else False

    first, second = wait('two native windows', ready)
    place(first, left)
    place(second, right)
    focus(second)
    frame('right-focused', (None, 0), 1)
    focus(first)
    frame('initial', (0, 0), 0)
    press(first, left)
    frame('left', (1, 0), 0)
    press(second, right)
    frame('both', (1, 1), 1)
    press(second, right)
    frame('right', (1, 2), 1)
    background = 'dce9fb'
    if mode == 'dev':
        background = 'f6e6ca'
        source = project / 'App.js'
        plain = source.read_text()
        hosts = set(re.findall(r'Metro HMR ready pid=(\d+)', trace()))

        def unchanged():
            text = trace()
            live = re.findall(r'Metro HMR ready pid=(\d+)', text)
            if len(hosts) != 2 or len(live) != 2 or set(live) != hosts or 'RN host status=' in text or windows() != {first, second}:
                raise RuntimeError('Metro recovery must keep both windows and their hosts')

        source.write_text(plain + '\nexport const broken = ;')
        frame('notice', ('notice', 'notice'), 1)
        unchanged()
        escape = lib.XKeysymToKeycode(conn, 0xff1b)
        for down in (1, 0):
            xt.XTestFakeKeyEvent(conn, escape, down, 0)
            lib.XSync(conn, 0)
        frame('dismissed', ('notice', 2), 1)
        unchanged()
        source.write_text(plain.replace('dce9fb', background))
        frame('refreshed', (1, 2), 1, background)
        unchanged()
        if trace().count('React Fast Refresh applied') < 2:
            raise RuntimeError('Both Metro clients must refresh in place')
        print('Shared Metro: failed update noticed in both windows, Escape clears one and the fix clears the other OK', flush=True)
        focus(first)
        frame('before-reload', (1, 2), 0, background)
        for symbol, down in [(0xffe3, 1), (ord('r'), 1), (ord('r'), 0), (0xffe3, 0)]:
            xt.XTestFakeKeyEvent(conn, lib.XKeysymToKeycode(conn, symbol), down, 0)
            lib.XSync(conn, 0)
        wait('replacement host', lambda: trace().count('Metro HMR ready pid=') == 3 and trace().count('RN host status=0') == 1)
        first, = wait('new native window', lambda: windows() - {second})
        size = sp.check_output(['import', '-window', str(first), '-format', '%wx%h', 'info:'], env=env, text=True, timeout=5)
        if size != '620x480':
            raise RuntimeError(f'Ctrl+R lost window size: {size}')
        lib.XMoveWindow(conn, c.c_ulong(first), *left[:2])
        focus(first)
        frame('reloaded', (0, 2), 0, background)
        print('Shared Metro: two state-preserving updates and one independent reload OK', flush=True)
    close(lib, conn, first)
    wait('one survivor', lambda: trace().count('RN host status=0') == (2 if mode == 'dev' else 1) and windows() == {second})
    press(second, right)
    frame('survivor', (None, 3), 1, background)
    if mode == 'dev':
        source.write_text(source.read_text().replace(background, 'e2efc4'))
        frame('survivor-refresh', (None, 3), 1, 'e2efc4')
        if trace().count('React Fast Refresh applied') < 3 or windows() != {second}:
            raise RuntimeError('The remaining Metro client must refresh without reopening a window')
        print('Shared Metro: last client retains state after peer exit OK', flush=True)

    def verify():
        text = trace()
        expected = 3 if mode == 'dev' else 2
        if len(set(re.findall(r'RN JSRuntimeFactory pid=(\d+)', text))) != expected:
            raise RuntimeError(f'Unexpected host count: {log}')
        for row in text.splitlines():
            if 'paint=' in row and not re.fullmatch(r'paint=cpu region=\d+,\d+,\d+,\d+ copy=\d+x\d+', row):
                raise RuntimeError(f'Interleaved frame diagnostic: {log}')
        for marker in ('Running "WindowsTest"', 'Stopped epoch=1 pending=0 retainedEmitters=0', 'Detached callbacks=0 modules=0',
                       'JS queue closed abandoned=0', 'Native module binding released', 'RN host status=0'):
            if text.count(marker) != expected:
                raise RuntimeError(f'Unexpected host lifecycle {marker}: {log}')
        if mode == 'dev':
            if text.count('Metro: http://') != 1 or len(set(re.findall(r'Metro HMR ready pid=(\d+)', text))) != 3:
                raise RuntimeError('Expected one Metro server and three distinct hosts')
            if list((Path(os.environ['XDG_CACHE_HOME'])/'unikit-desktop').rglob('dev-*')):
                raise RuntimeError('Development window cache retained')
        elif text.count('Built WindowsTest:') != int(mode == 'aot') or 'Metro HMR ready' in text:
            raise RuntimeError('Expected a single shared AOT build or cached launch')
        print(mode, 'Two windows: layout, state, focus, independent close and final shutdown OK', flush=True)
    return second, verify


with tempfile.TemporaryDirectory(prefix='unikit-windows-') as tmp:
    project = Path(tmp)/'app'
    project.mkdir()
    os.environ['XDG_CACHE_HOME'] = str(Path(tmp)/'cache')
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"WindowsTest"}')
    (project/'index.js').write_text("import {AppRegistry} from 'react-native'; import App from './App'; AppRegistry.registerComponent('WindowsTest', () => App);")
    for mode in ('dev', 'aot', 'run'):
        shutil.copyfile(ROOT/'test/windows/App.js', project/'App.js')
        smoke(mode, str(project), 'Window', exercise, screen='1600x720x24', options=['--windows', '2'])
    disconnect(project, windows=2)
