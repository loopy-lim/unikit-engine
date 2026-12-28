import ctypes as c
import os
import re
import shutil
import signal
import sys
import subprocess as sp
import tempfile
import time
from pathlib import Path
from smoke import ROOT, close, virtual_display


def exercise(env, out, project, mode):
    lib, xt = c.CDLL('libX11.so.6'), c.CDLL('libXtst.so.6')
    lib.XOpenDisplay.restype = c.c_void_p
    conn = c.c_void_p(lib.XOpenDisplay(env['DISPLAY'].encode()))
    if not conn.value:
        raise RuntimeError('No isolated display')
    log = out/f'{mode}.log'
    cmd = [ROOT/'bin/unikit-desktop.mjs', 'dev', project]
    if mode == 'aot':
        cmd.append('--aot')
    with log.open('w') as output:
        app = sp.Popen(cmd, env=env, cwd=ROOT, stdout=output, stderr=output, start_new_session=True)
    def wait(label, timeout=4):
        end = time.monotonic()+timeout
        while app.poll() is None and time.monotonic() < end:
            frames = [line for line in log.read_text(errors='replace').splitlines() if line.startswith('presented ')]
            if frames and (label in frames[-1] if isinstance(label, str) else label.search(frames[-1])):
                print(mode, frames[-1], flush=True)
                return
            time.sleep(.04)
        raise RuntimeError(f'Not seen: {label}: {log}')
    def key(name, modifier=None):
        keys = modifier.split('+') + [name] if modifier else [name]
        for down in (1,0):
            for k in keys if down else reversed(keys):
                code = lib.XKeysymToKeycode(conn,lib.XStringToKeysym(k.encode()))
                if not code:
                    raise RuntimeError(k)
                xt.XTestFakeKeyEvent(conn,code,down,0)
            lib.XSync(conn,0)
            if down:
                time.sleep(.035)
        time.sleep(.09)
    def move(x, y=125):
        xt.XTestFakeMotionEvent(conn,-1,x,y,0)
        lib.XSync(conn,0)
        time.sleep(.07)
    gtk = [sys.executable, '-B', ROOT/'test/editor/clipboard.py']
    gtk_env = dict(env, GDK_BACKEND='x11', NO_AT_BRIDGE='1', GSETTINGS_BACKEND='memory', HOME=str(out/mode), XDG_CONFIG_HOME=str(out/mode/'config'), XDG_RUNTIME_DIR=str(out/mode/'run'))
    def paste_from_peer(text):
        peer = sp.Popen(gtk+[text], env=gtk_env, stdout=sp.PIPE, text=True)
        try:
            if peer.stdout.readline().strip() != 'ready':
                raise RuntimeError('GTK clipboard not ready')
            key('v','Control_L')
            time.sleep(.15)
        finally:
            peer.terminate()
            peer.wait(timeout=5)
    def capture(name):
        image = out/f'{mode}-{name}.png'
        sp.run(['import','-window','root',image], env=env,check=True,timeout=5)
        return sp.check_output(['magick',image,'-crop','400x60+40+100','-depth','8','rgb:-'])
    try:
        wait('Editor [a😀b]',60)
        move(260)
        lib.XDefaultRootWindow.restype = c.c_ulong
        root, child = c.c_ulong(lib.XDefaultRootWindow(conn)), c.c_ulong()
        coords = [c.c_int() for _ in range(5)]
        if not lib.XQueryPointer(conn, root, c.byref(root), c.byref(child), *(c.byref(n) for n in coords)) or not child.value:
            raise RuntimeError('No window under pointer')
        lib.XSetInputFocus(conn,child,2,0)
        lib.XSync(conn,0)
        for down in (1,0):
            xt.XTestFakeButtonEvent(conn,1,down,0)
        lib.XSync(conn,0)
        time.sleep(.35)
        key('Left')
        wait('[a😀b] 3:3')
        key('Left','Shift_L')
        wait('[a😀b] 1:3')
        selection = capture('selection')
        key('space', 'Alt_L')
        for name, down, delay in [('Alt_L', 1, .04), ('space', 1, .12), ('Alt_L', 0, 1.4), ('space', 0, .12)]:
            code = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(name.encode()))
            if not code or not xt.XTestFakeKeyEvent(conn, code, down, 0):
                raise RuntimeError('Window shortcut input failed')
            lib.XSync(conn, 0)
            time.sleep(delay)
        wait('[a😀b] 1:3')
        if capture('window-shortcut') != selection:
            raise RuntimeError('Alt+Space changed the text selection')
        print(mode, 'Alt+Space preserves the selection OK', flush=True)
        key('c','Control_L')
        if sp.check_output(gtk, env=gtk_env, text=True, timeout=5) != '😀':
            raise RuntimeError('GTK did not receive selected emoji')
        key('x')
        wait('[axb] 2:2')
        wait('k=x4,#')
        key('Home')
        key('v','Control_L')
        wait('[😀axb] 2:2')
        key('Delete')
        wait('[😀xb] 2:2')
        key('BackSpace')
        wait('[xb] 0:0')
        wait('k=x4,,,B4,#')
        move(50)
        xt.XTestFakeButtonEvent(conn,1,1,0)
        move(200)
        xt.XTestFakeButtonEvent(conn,1,0,0)
        lib.XSync(conn,0)
        wait('[xb] 0:2')
        key('x','Control_L')
        wait('[] 0:0')
        key('v','Control_L')
        wait('[xb] 2:2')
        key('a','Control_L')
        key('BackSpace')
        wait('[] 0:0')
        wait('k=x4,,,B4,,,B2,#')
        paste_from_peer('123456789😀')
        wait('[] 0:0')
        paste_from_peer('외부😀')
        wait('[외부😀] 4:4')
        key('Home')
        key('End','Shift_L')
        wait('[외부😀] 0:4')
        key('Delete')
        wait('[] 0:0')
        before = capture('empty')
        key('space','Control_L')
        time.sleep(.25)
        for k in 'gks':
            key(k)
        time.sleep(.15)
        visible = capture('preedit') != before
        wait('[] 0:0')
        for k in 'rmf':
            key(k)
        wait('[한] 1:1')
        key('space','Control_L')
        wait('[한글] 2:2')
        capture('hangul')
        if not visible:
            raise RuntimeError('Missing visible preedit')
        key('Left')
        key('z')
        wait('[한z글] 2:2')
        wait(re.compile(r'k=x4,,,B4,,,B2,,+z2,#'))
        key('Return')
        wait('[한z글] 2:2 done')
        wait(re.compile(r'k=x4,,,B4,,,B2,,+z2,E3!#'))
        move(260)
        for down in (1,0):
            xt.XTestFakeButtonEvent(conn,1,down,0)
        lib.XSync(conn,0)
        time.sleep(.25)
        key('a','Control_L')
        paste_from_peer('하나 ab😀')
        wait('[하나 ab😀] 7:7')
        key('Left','Control_L')
        wait('[하나 ab😀] 5:5')
        key('Left','Control_L+Shift_L')
        wait('[하나 ab😀] 3:5')
        selection = capture('word-selection')
        key('Delete','Control_L')
        wait('[하나 😀] 3:3')
        key('z','Control_L')
        wait('[하나 ab😀] 3:5')
        if capture('word-undo') != selection:
            raise RuntimeError('Undo did not restore the selected word and caret')
        key('y','Control_L')
        wait('[하나 😀] 3:3')
        key('z','Control_L')
        key('z','Control_L+Shift_L')
        wait('[하나 😀] 3:3')
        key('BackSpace','Control_L')
        wait('[😀] 0:0')
        key('z','Control_L')
        wait('[하나 😀] 3:3')
        key('Home','Control_L')
        key('Right','Control_L')
        wait('[하나 😀] 2:2')
        key('Delete','Control_L+Shift_L')
        wait('[하나] 2:2')
        key('BackSpace','Control_L+Shift_L')
        wait('[] 0:0')
        key('z','Control_L')
        wait('[하나] 2:2')
        for ch in ('a', 'b', 'space', 'c', 'd'):
            key(ch)
        wait('[하나ab cd] 7:7')
        key('z','Control_L')
        wait('[하나ab] 4:4')
        key('z','Control_L')
        wait('[하나] 2:2')
        key('y','Control_L')
        wait('[하나ab] 4:4')
        key('BackSpace')
        key('BackSpace')
        wait('[하나] 2:2')
        key('z','Control_L')
        wait('[하나ab] 4:4')
        move(51,245)
        for down in (1,0):
            xt.XTestFakeButtonEvent(conn,1,down,0)
        lib.XSync(conn,0)
        wait('long=0')
        time.sleep(.25)
        key('End')
        wait('long=22')
        key('space','Control_L')
        for k in 'gks':
            key(k)
        capture('long-preedit')
        move(52,245)
        for down in (1,0):
            xt.XTestFakeButtonEvent(conn,1,down,0)
        lib.XSync(conn,0)
        wait(re.compile(r'long=16 n=0 '))
        capture('cancelled')
        time.sleep(.25)
        key('Home')
        wait(re.compile(r'long=0 n=0 '))
        move(90, 375)
        for down in (1, 0):
            xt.XTestFakeButtonEvent(conn, 1, down, 0)
        lib.XSync(conn, 0)
        time.sleep(.25)
        key('space', 'Control_L')
        for k in 'gks':
            key(k)
        wait('protected=3')
        move(700, 510)
        for down in (1, 0):
            xt.XTestFakeButtonEvent(conn, 1, down, 0)
        lib.XSync(conn, 0)
        time.sleep(.2)
        image = out/f'{mode}-protected.png'
        sp.run(['import', '-window', 'root', image], env=env, check=True, timeout=5)
        def field(x):
            return sp.check_output(['magick', image, '-crop', f'240x60+{x}+340', '-depth', '8', 'rgb:-'], timeout=5)
        if field(40) != field(320) or 'gks' in log.read_text(errors='replace'):
            raise RuntimeError('Unexpected secure input rendering or trace with XIM active')
        print(mode, 'Secure input bypasses XIM and matches mask OK')
        for x, action in [(40, 'override=next clear=0'), (320, 'override=next clear=1')]:
            move(x+200, 470)
            for down in (1, 0):
                xt.XTestFakeButtonEvent(conn, 1, down, 0)
            lib.XSync(conn, 0)
            time.sleep(.25)
            def field_ink():
                return sp.check_output(['import', '-window', 'root', '-crop', f'240x60+{x}+440', '-depth', '8', 'rgb:-'], env=env, timeout=5)
            initial = field_ink()
            key('space', 'Control_L')
            for k in 'gks':
                key(k)
            wait('commits=0')
            if initial == field_ink():
                raise RuntimeError('Missing preedit before replacement')
            move(x+120, 550)
            wait(action+' commits=0')
            time.sleep(.25)
            replaced = field_ink()
            key('space', 'Control_L')
            time.sleep(.25)
            wait(action+' commits=0')
            if replaced == initial or replaced != field_ink():
                raise RuntimeError(f'Preedit survived replacement: {out}')
        print(mode, 'XIM composing value replacement and imperative clear OK')
        close(lib,conn)
        status = app.wait(timeout=12)
        trace = log.read_text(errors='replace')
        if status or not all(x in trace for x in ['pending=0 retainedEmitters=0','abandoned=0','RN host status=0']):
            raise RuntimeError(f'Bad shutdown: {log}')
    finally:
        if app.poll() is None:
            os.killpg(app.pid,signal.SIGKILL)
            app.wait()
        lib.XCloseDisplay(conn)


def run(out, project, mode):
    with virtual_display(out) as display:
        env = dict(os.environ,DISPLAY=display,XMODIFIERS='@im=fcitx',LANG='C.UTF-8',LC_ALL='C.UTF-8',
                   XDG_CACHE_HOME=str(out/'cache'),XDG_DATA_HOME=str(out/'data'),UNIKIT_DESKTOP_TRACE_FIXTURE='1')
        for name in ('WAYLAND_DISPLAY','WAYLAND_SOCKET','WINIT_X11_SCALE_FACTOR','FB_DRM_DEVICE','DBUS_SESSION_BUS_ADDRESS'):
            env.pop(name,None)
        home = out/mode
        profile = home/'config/fcitx5/profile'
        profile.parent.mkdir(parents=True)
        profile.write_text('[Groups/0]\nName=Default\nDefault Layout=us\nDefaultIM=hangul\n\n[Groups/0/Items/0]\nName=keyboard-us\n\n[Groups/0/Items/1]\nName=hangul\n\n[GroupOrder]\n0=Default\n')
        (profile.parent/'conf').mkdir()
        (profile.parent/'conf/xim.conf').write_text('UseOnTheSpot=True\n')
        (home/'run').mkdir(mode=0o700)
        isolated = dict(env,HOME=str(home),XDG_CONFIG_HOME=str(home/'config'),XDG_RUNTIME_DIR=str(home/'run'))
        with (out/f'{mode}-fcitx.log').open('w') as stream:
            ime = sp.Popen(['dbus-run-session','--','fcitx5','--disable','all','--enable','xcb,xim,keyboard,hangul,dbus'],env=isolated,stdout=stream,stderr=stream,start_new_session=True)
        try:
            time.sleep(.6)
            if ime.poll() is not None:
                raise RuntimeError('Fcitx failed')
            exercise(env,out,project,mode)
        finally:
            if ime.poll() is None:
                os.killpg(ime.pid,signal.SIGTERM)
                ime.wait(timeout=5)


out = Path(tempfile.mkdtemp(prefix='unikit-editor-'))
print(out,flush=True)
workspace = tempfile.TemporaryDirectory(prefix='unikit-editor-app-')
project = Path(workspace.name)
for name in ('package.json','bun.lock'):
    shutil.copyfile(ROOT/'runtime/js'/name,project/name)
shutil.copyfile(ROOT/'test/editor/index.js',project/'index.js')
(project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
(project/'app.json').write_text('{"name":"Editor"}')
sp.run(['bun','install','--ignore-scripts','--frozen-lockfile'],cwd=project,check=True,stdout=sp.DEVNULL)
with workspace:
    for mode in ('dev','aot'):
        run(out,project,mode)
