import json
import os
import re
import shutil
import subprocess as sp
import tempfile
from pathlib import Path
from smoke import virtual_display

root = Path(__file__).resolve().parents[1]
project = root/'.build/js'
host = root/'.build/runtime/rn-host'
cli = root/'bin/unikit-desktop.mjs'
for name in ('index.js', 'babel.config.js'):
    shutil.copyfile(root/'test/reanimated'/name, project/name)

env = {key: value for key, value in os.environ.items() if not key.startswith('FB_')}
for key in ('DISPLAY', 'WAYLAND_DISPLAY', 'UNIKIT_DESKTOP_HOST'):
    env.pop(key, None)
env['XDG_CACHE_HOME'] = tempfile.mkdtemp(prefix='unikit-slide-')
args = [project, '--app', 'Slide', '--entry', 'index.js']
info = json.loads(sp.check_output([cli, 'doctor', *args], env=env))
if Path(info['host']) != host:
    raise RuntimeError('Not the local runtime')
sp.run([cli, 'build', *args], env=env, check=True)
build = Path(json.loads((Path(info['cache'])/'latest.json').read_text()))
with virtual_display(build) as display:
    env.update(DISPLAY=display, FB_VIRTUAL_X11='1', FB_APP='Slide', FB_FRAME_PROBE='Slide',
               FB_BUNDLE_PATH=str(build/'app.bundle.js'))
    log = build/'slide.log'
    print(log, flush=True)
    with log.open('w') as file:
        sp.run([host, f'--aot-program-file={build}/app.aot'], stdout=file, stderr=sp.STDOUT, env=env, check=True, timeout=20)
text = log.read_text()
positions = [float(x) for x in re.findall(r'^SLIDE \d+ \d+ \d+ ([\d.]+)$', text, re.M)]
if len(positions) != 100 or positions[0] > 45 or positions[-1] != 360 or positions != sorted(positions) or len(set(positions)) <= 10:
    raise RuntimeError('Invalid mounted animation path')
if text.count('X11_BUFFER ') != 100 or 'DISPLAY ' in text or not all(marker in text for marker in (
        'ReanimatedModule: installed', 'Worklets Hermes created', 'pending=0 retainedEmitters=0',
        'Detached callbacks=0 modules=0', 'JS queue closed abandoned=0', 'RN host status=0')):
    raise RuntimeError('Invalid virtual animation trace')
print('Reanimated Xvfb: 100 buffers, clean shutdown')
