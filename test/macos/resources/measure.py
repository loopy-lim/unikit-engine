import json
import os
import statistics as stats
import subprocess as sp
import sys
import time
from pathlib import Path

from PIL import Image, ImageChops

cwd = Path.cwd()
root = Path('.build/resources').resolve()
os.chdir(root)
os.environ.pop('ELECTRON_RUN_AS_NODE', None)
apps = {'bun': 'rn/dist/ResourceProbe.app', 'electron': 'electron/Electron.app', 'nsh': 'nsh/dist/ResourceProbe.app'}


def usage(pid):
    rows = sp.check_output(['./usage', str(pid)], text=True).splitlines()
    data = [list(map(float, row.split())) for row in rows]
    return {'time': time.monotonic(), 'pids': sorted(int(row[0]) for row in data),
            'peak': data[0][4] / 2**20 if len(data) == 1 else None,
            'cpu': sum(row[1] for row in data), 'footprint': sum(row[2] for row in data) / 2**20,
            'rss': sum(row[3] for row in data) / 2**20}


def screenshot(pid, path):
    wid, width, height = sp.check_output(['./window', str(pid)], text=True, timeout=9).split()
    sp.run(['screencapture', '-x', '-o', '-l' + wid, path], check=True, timeout=3)
    with Image.open(path) as image:
        size = [int(width), int(height)]
        if image.size != (2 * size[0], 2 * size[1]):
            raise RuntimeError(f'Unexpected pixel scale or resize: {path} {size} {image.size}')
        counts = image.crop((0, 64, image.width, image.height)).convert('RGB').getcolors(2**24)
        blue = sum(n for n, (r, g, b) in counts if r < 65 and 50 < g < 95 and 90 < b < 125)
        yellow = sum(n for n, (r, g, b) in counts if r > 225 and 180 < g < 225 and b < 135)
        if not 230000 < blue < 310000:
            raise RuntimeError(f'Missing 100-cell grid in {path}: {blue}')
        return size, round(yellow / (3 * 24 * 4), 2)


def content_pixels(path):
    with Image.open(path) as image:
        return image.crop((0, 64, image.width, image.height)).convert('RGB')


def measure(name, round_id, profile=False):
    prefix = f'{round_id}-{name}'
    bundle = Path(apps[name]) / 'Contents'
    binary = sp.check_output(['plutil', '-extract', 'CFBundleExecutable', 'raw', '-o', '-', bundle / 'Info.plist'], text=True).strip()
    command = [bundle / 'MacOS' / binary]
    if name == 'electron':
        command.append(f'--user-data-dir={root}/profile')
    with open(prefix + '.log', 'w') as log:
        proc = sp.Popen(command, stdout=log, stderr=log)
    profilers = []
    try:
        sp.check_output(['./window', str(proc.pid)], timeout=9)
        start = time.monotonic()
        result = {'app': name, 'round': round_id}
        samples = {}

        def at(t):
            time.sleep(max(0, start + t - time.monotonic()))
            if proc.poll() is not None or time.monotonic() - start > t + 0.15:
                raise RuntimeError(f'{prefix}: missed deadline or exited at {t}')

        def phase(key, t, count):
            series = []
            for i in range(count):
                at(t + i * 0.25)
                series.append(usage(proc.pid))
            if any(s['pids'] != series[0]['pids'] for s in series):
                raise RuntimeError(f'{prefix}: process tree changed')
            samples[key] = series
            seconds = series[-1]['time'] - series[0]['time']
            result[key] = {'cpu': (series[-1]['cpu'] - series[0]['cpu']) / seconds * 100,
                           'processes': len(series[0]['pids']),
                           **{metric: stats.median(s[metric] for s in series) for metric in ('footprint', 'rss')}}

        at(0.7)
        size, idle = screenshot(proc.pid, prefix + '-idle.png')
        phase('idle', 1.25, 10)
        at(4.75)
        mid_size, mid = screenshot(proc.pid, prefix + '-moving.png')
        if profile:
            for pid in samples['idle'][0]['pids']:
                profilers.append(sp.Popen(['sample', str(pid), '2', '-file', f'{prefix}-{pid}.sample'], stdout=sp.DEVNULL))
        phase('active', 5.25, 14)
        at(9.7)
        end_size, end = screenshot(proc.pid, prefix + '-end.png')
        if not (size == mid_size == end_size and idle < 1 and 1 < mid < 50 and abs(end - 100) < 1):
            raise RuntimeError(f'{prefix}: unexpected screen {size} {mid_size} {end_size}, progress {idle} {mid} {end}')
        if name == 'electron' and result['active']['processes'] < 4:
            raise RuntimeError('Missing Electron helpers')
        if name in ('hermes', 'hermes-rustra', 'default', 'baseline'):
            output = Path(prefix + '.log').read_text()
            marker = {'hermes-rustra': 'RUSTRA_HERMES_ADD_OK', 'default': 'RUSTRA_ENGINE_OK', 'baseline': 'RUSTRA_ENGINE_OK'}.get(name, '')
            if 'RESOURCE_DONE 100 ' not in output or marker not in output:
                raise RuntimeError(f'{prefix}: missing workload or Rustra call')
        if name in ('default', 'baseline'):
            at(10.5)
            settled = usage(proc.pid)
            if settled['pids'] != [proc.pid] or settled['peak'] < max(s['footprint'] for series in samples.values() for s in series):
                raise RuntimeError(f'{prefix}: invalid single-process peak')
            result['peak'] = settled['peak']
            result['settled'] = settled['footprint']
        for profiler in profilers:
            if profiler.wait(timeout=5) != 0:
                raise RuntimeError(f'{prefix}: sample failed')
        result.update(size=size, progress=[idle, mid, end])
        Path(prefix + '.json').write_text(json.dumps({'result': result, 'samples': samples}, indent=2))
        print(json.dumps(result), flush=True)
        return result
    finally:
        for profiler in profilers:
            if profiler.poll() is None:
                profiler.kill()
                profiler.wait()
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=4)
            except sp.TimeoutExpired:
                proc.kill()
                proc.wait()
                raise


if __name__ == '__main__':
    compare = sys.argv[1:] == ['--compare-idle']
    hermes = sys.argv[1:] == ['--compare-hermes']
    default = sys.argv[1:] == ['--compare-default']
    if default or 'default' in sys.argv[1:]:
        apps = {'bun': 'default-bun/ResourceProbe.app', 'default': 'default/ResourceProbe.app'}
    memory = len(sys.argv) == 3 and sys.argv[1] == '--compare-memory'
    if memory:
        apps = {'baseline': cwd / sys.argv[2] / 'ResourceProbe.app', 'default': 'default/ResourceProbe.app'}
    if sys.argv[1:] and not (compare or hermes or default or memory):
        for app in sys.argv[1:]:
            measure(app, 'profile', True)
    else:
        if hermes:
            apps = {'aot': 'aot/ResourceProbe.app', 'hermes': 'hermes/ResourceProbe.app',
                    'hermes-rustra': 'hermes-rustra/ResourceProbe.app', 'nsh': apps['nsh']}
        elif compare:
            apps = {'before': 'before/ResourceProbe.app', 'bun': apps['bun'],
                    'aot': 'aot/ResourceProbe.app', 'nsh': apps['nsh']}
        for path in apps.values():
            if not Path(path).is_dir():
                raise FileNotFoundError(path)
        prefix = 'memory-' if memory else 'default-' if default else 'hermes-' if hermes else 'idle-' if compare else ''
        runs = [measure(name, f'{prefix}{i}') for i in range(1, 6) for name in apps]
        if len({tuple(r['size']) for r in runs}) != 1:
            raise RuntimeError('Window sizes differ')
        if memory:
            for i in range(1, 6):
                for phase in ('idle', 'end'):
                    before = content_pixels(f'{prefix}{i}-baseline-{phase}.png')
                    after = content_pixels(f'{prefix}{i}-default-{phase}.png')
                    if ImageChops.difference(before, after).getbbox():
                        raise RuntimeError(f'Content pixels changed in round {i}: {phase}')
            print('IDLE END PIXEL_PARITY OK')
        for name in apps:
            if memory:
                for metric in ('peak', 'settled'):
                    values = [r[metric] for r in runs if r['app'] == name]
                    print(name, metric, *(round(v, 3) for v in (stats.median(values), min(values), max(values))))
            for phase in ('idle', 'active'):
                for metric in ('footprint', 'rss', 'cpu'):
                    values = [r[phase][metric] for r in runs if r['app'] == name]
                    print(name, phase, metric, *(round(v, 3) for v in (stats.median(values), min(values), max(values))))
