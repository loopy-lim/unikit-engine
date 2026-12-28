import ctypes as c
import os
import re
import shutil
import subprocess as sp
import sys
import tempfile
import time
from pathlib import Path
from smoke import ROOT, smoke

SCHEMA = 'org.gnome.desktop.interface'
light = [
    ('check', 'first=light scheme=light hook=light last=- events=0 bad=-', True),
    (165, 'first=light scheme=dark hook=dark last=dark events=1 bad=-', True),
    (165, 'first=light scheme=dark hook=dark last=dark events=1 bad=-', False),
    (55, 'first=light scheme=light hook=light last=light events=2 bad=-', True),
    ('prefer-dark', 'first=light scheme=light hook=light last=light events=2 bad=-', False),
    (275, 'first=light scheme=dark hook=dark last=dark events=3 bad=-', True),
    (385, 'first=light scheme=dark hook=dark last=dark events=3 bad=-', False),
    ('default', 'first=light scheme=light hook=light last=light events=4 bad=-', True),
    ('prefer-light', 'first=light scheme=light hook=light last=light events=4 bad=-', False),
    (495, 'first=light scheme=light hook=light last=light events=4 bad=rejected', True),
    (165, 'first=light scheme=dark hook=dark last=dark events=5 bad=rejected', True),
    (385, 'first=light scheme=light hook=light last=light events=6 bad=rejected', True),
]
dark = [
    ('check', 'first=dark scheme=dark hook=dark last=- events=0 bad=-', True),
    (55, 'first=dark scheme=light hook=light last=light events=1 bad=-', True),
    ('default', 'first=dark scheme=light hook=light last=light events=1 bad=-', False),
    (275, 'first=dark scheme=light hook=light last=light events=1 bad=-', False),
    ('prefer-dark', 'first=dark scheme=dark hook=dark last=dark events=2 bad=-', True),
    (165, 'first=dark scheme=dark hook=dark last=dark events=2 bad=-', False),
    (495, 'first=dark scheme=dark hook=dark last=dark events=2 bad=rejected', True),
    (55, 'first=dark scheme=light hook=light last=light events=3 bad=rejected', True),
    (385, 'first=dark scheme=dark hook=dark last=dark events=4 bad=rejected', True),
]


def setting(env, key, value):
    if env.get('GSETTINGS_BACKEND') != 'keyfile' or env.get('XDG_CONFIG_HOME') != str(project/'private-config'):
        raise RuntimeError('Refusing non-isolated GSettings access')
    schema = 'org.gnome.desktop.a11y.applications' if key == 'screen-reader-enabled' else SCHEMA
    sp.run(['gsettings', 'set', schema, key, value], env=env, check=True, capture_output=True, timeout=5)


def exercise(mode, steps):
    def run(out, lib, conn, env, app):
        xt = c.CDLL('libXtst.so.6')
        log = out/'host.log'

        def latest():
            frames = [match[1] for line in log.read_text(errors='replace').splitlines()
                      if (match := re.match(r'^presented \d+x\d+ (.*)$', line))]
            return frames[-1] if frames else ''

        def click(x, y=65):
            xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
            lib.XSync(conn, 0)
            time.sleep(.05)
            xt.XTestFakeButtonEvent(conn, 1, 1, 0)
            xt.XTestFakeButtonEvent(conn, 1, 0, 0)
            lib.XSync(conn, 0)

        for action, expected, changed in steps + [
            ('revert', 'scheme=dark hook=dark last=dark events=6' if mode == 'aot' else 'scheme=light hook=light last=light events=8', True),
            ('check', 'prefs= watch=1 read=0/0', True),
            (('screen-reader-enabled', 'true'), 'prefs=S1 watch=1', True),
            (('enable-animations', 'false'), 'prefs=S1M1 watch=1', True),
            (('enable-animations', 'false'), 'prefs=S1M1 watch=1', False),
            (605, 'prefs=S1M1 watch=0 read=1/1', True),
            (('screen-reader-enabled', 'false'), 'prefs=S1M1 watch=0', False),
            (('enable-animations', 'true'), 'prefs=S1M1 watch=0', False),
            (715, 'prefs=S1M1 watch=0 read=0/0', True),
        ]:
            if isinstance(action, tuple):
                setting(env, *action)
            elif isinstance(action, int):
                click(action)
            elif action == 'revert':
                click(55, 125)
            elif action != 'check':
                setting(env, 'color-scheme', action)
            if not changed:
                time.sleep(.7)
            deadline = time.monotonic()+6
            while app.poll() is None and expected not in latest() and time.monotonic() < deadline:
                time.sleep(.05)
            shown = latest()
            if expected not in shown:
                raise RuntimeError(f'Expected {expected!r}, last frame shows {shown!r} in {log}')
            if 'hook=' in expected:
                scheme = 'dark' if 'hook=dark' in expected else 'light'
                image = out/f'{scheme}.png'
                sp.run(['import', '-window', 'root', image], check=True, env=env, timeout=5)
                rgb = sp.check_output(['magick', image, '-crop', '1x1+400+300', '-depth', '8', 'rgb:-'], timeout=5)
                if rgb.hex() != {'dark': '16243b', 'light': 'fafbfd'}[scheme]:
                    raise RuntimeError(f'Wrong theme pixels: {image}')
            print(mode, action, shown, flush=True)
        trace = log.read_text(errors='replace')
        if 'TurboModule Appearance: installed' not in trace:
            raise RuntimeError(f'Appearance module missing: {log}')
        for line in trace.splitlines():
            if re.match(r'^E\d{8} .* AnimatedNodes\.cpp:123\] C\+\+ Animated was setup without a way to update UI\. Animations will not work\.$', line):
                continue
            if 'GSettings changes unavailable' in line or 'error:' in line or re.match(r'^[EF]\d{8} ', line):
                raise RuntimeError(f'Unexpected runtime error in {log}: {line}')
    return run


with tempfile.TemporaryDirectory(prefix='unikit-appearance-') as temp:
    project = Path(temp)
    isolated = dict(os.environ, GSETTINGS_BACKEND='keyfile', XDG_CONFIG_HOME=str(project/'private-config'))
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(ROOT/'test/appearance/index.js', project/'index.js')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"Appearance"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    os.environ.update({key: isolated[key] for key in ('GSETTINGS_BACKEND', 'XDG_CONFIG_HOME')})
    for mode in sys.argv[1:] or ('dev', 'aot'):
        setting(isolated, 'color-scheme', 'prefer-dark' if mode == 'aot' else 'default')
        setting(isolated, 'screen-reader-enabled', 'false')
        setting(isolated, 'enable-animations', 'true')
        keyfile = project/'private-config/glib-2.0/settings/keyfile'
        if not keyfile.is_file() or 'color-scheme' not in keyfile.read_text():
            raise RuntimeError(f'Isolated keyfile was not written: {keyfile}')
        smoke(mode, str(project), 'Appearance', exercise(mode, dark if mode == 'aot' else light))
