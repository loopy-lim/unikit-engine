from pathlib import Path
import re
import time
import shutil
import subprocess as sp
import tempfile
from smoke import ROOT, smoke


def exercise(out, lib, conn, env, app):
    def capture(path):
        sp.run(['import', '-window', 'root', path], env=env, check=True, timeout=5)
        pixels = sp.check_output(['magick', path, '-depth', '8', 'gray:-'])
        return [pixels[y*800:(y+60)*800] for y in range(60, 600, 60)]
    path = out/'fonts.png'
    rows = capture(path)
    widths = [max(i % 800 for i, value in enumerate(row) if value < 128) for row in rows]
    if not (rows[0] == rows[1] and rows[2] == rows[3] and widths[0] < 100 and min(widths[2:]) > 190
            and len(set(rows[3:6])) == 3 and rows[4].count(0) > rows[2].count(0)
            and rows[6] == rows[7] == rows[8] and rows[6] not in rows[:6]):
        raise RuntimeError(f'Font mismatch: {widths} {path}')
    print('Font extents', widths, flush=True)
    if mode != 'dev':
        return
    log = out/'host.log'
    for count, face in enumerate(['Bold', None, 'Regular'], 2):
        if face:
            shutil.copyfile(otf/f'NimbusMonoPS-{face}.otf', target)
        else:
            target.unlink()
        deadline = time.monotonic() + 16
        while app.poll() is None and time.monotonic() < deadline:
            trace = log.read_text(errors='replace')
            hosts = set(re.findall(r'Metro HMR ready pid=(\d+)', trace))
            if len(hosts) == count and trace.count('RN host status=0') == count - 1:
                current = capture(out/f'fonts-{face}.png')
                if current[:6] == rows[:6] and (
                    (face == 'Bold' and current[6] == current[8] and current[6] not in (rows[6], rows[0]) and current[7] == rows[0])
                    or (not face and current[6:] == [rows[0]] * 3)
                    or (face == 'Regular' and current == rows)):
                    print('Font reload', count, face, flush=True)
                    break
            time.sleep(.12)
        else:
            raise RuntimeError(f'Font reload failed: {face} {log}')


with tempfile.TemporaryDirectory(prefix='unikit-fonts-') as temp:
    project = Path(temp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(ROOT/'test/fonts/index.js', project/'index.js')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"Fonts"}')
    fonts = Path('/usr/share/fonts/liberation')
    shutil.copyfile(fonts/'LiberationMono-Regular.ttf', project/'MonoAlias.ttf')
    folder = project/'assets/fonts'
    folder.mkdir(parents=True)
    otf = Path('/usr/share/fonts/gsfonts')
    target = folder/'AliasOTF.otf'
    shutil.copyfile(otf/'NimbusMonoPS-Regular.otf', target)
    for name in ('LiberationMono-Bold.ttf', 'LiberationMono-Italic.ttf'):
        shutil.copyfile(fonts/name, folder/name)
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode in ('dev', 'aot', 'run'):
        smoke(mode, str(project), 'Fonts', exercise)
