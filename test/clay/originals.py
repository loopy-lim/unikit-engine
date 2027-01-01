import argparse
import ctypes as c
from contextlib import ExitStack, contextmanager
import json
from itertools import count
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import sys
import tempfile
import time
from statistics import median

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from original_inputs import verify, verify_apps
from smoke import ROOT, close, focus_window, virtual_display


def memory_kib(pid):
    proc = Path('/proc')/str(pid)
    children = (proc/'task'/str(pid)/'children').read_text().split()
    if len(children) != 1 or (Path('/proc')/children[0]/'comm').read_text().strip() != 'unikit-hermes':
        raise RuntimeError('Expected one Hermes worker')
    def sample(process):
        try:
            info = (process/'smaps_rollup').read_text()
        except (PermissionError, FileNotFoundError):
            return int(re.search(r'^VmRSS:\s+(\d+) kB', (process/'status').read_text(), re.M)[1]), None
        return tuple(int(re.search(fr'^{key}:\s+(\d+) kB', info, re.M)[1]) for key in ('Rss', 'Pss'))

    return (*sample(proc), *sample(Path('/proc')/children[0]))


@contextmanager
def session(package, env, output, scenario=None, rounds=0, tab_stress=0, soak_seconds=0):
    lib, xt = c.CDLL('libX11.so.6'), c.CDLL('libXtst.so.6')
    lib.XOpenDisplay.restype = c.c_void_p
    conn = c.c_void_p(lib.XOpenDisplay(env['DISPLAY'].encode()))
    if not conn.value:
        raise RuntimeError('Cannot open Xvfb display')
    screenshot = output/'screen.png'
    log = output/'host.log'
    tab_delays = []

    def selected(x):
        lib.XDefaultRootWindow.restype = lib.XGetPixel.restype = c.c_ulong
        lib.XGetImage.restype = c.c_void_p
        root = c.c_ulong(lib.XDefaultRootWindow(conn))
        image = c.c_void_p(lib.XGetImage(conn, root, x, 545, 1, 1, c.c_ulong(-1), 2))
        if not image:
            raise RuntimeError('Cannot read RiderApp tab indicator')
        color = lib.XGetPixel(image, 0, 0)
        lib.XDestroyImage(image)
        return color == 0xd6f36a

    def click(x, y, text='', *, wheel=0):
        measure = scenario is rider and y == 567 and (rounds or tab_stress or soak_seconds)
        if measure and selected(x):
            raise RuntimeError('RiderApp tab was already selected')
        start = time.monotonic()
        xt.XTestFakeMotionEvent(conn, -1, x, y, 0)
        lib.XSync(conn, 0)
        if text:
            focus_window(lib, conn)
        for _ in range(wheel or 1):
            for down in [1, 0]:
                xt.XTestFakeButtonEvent(conn, 5 if wheel else 1, down, 0)
            if wheel:
                lib.XSync(conn, 0)
                time.sleep(.02)
        for char in text:
            key = lib.XKeysymToKeycode(conn, 0xff08 if char == '\b' else ord(char))
            for down in [1, 0]:
                xt.XTestFakeKeyEvent(conn, key, down, 0)
            if scenario is None:
                lib.XSync(conn, 0)
                time.sleep(.08)
        lib.XSync(conn, 0)
        if measure:
            while not selected(x):
                if app.poll() is not None or time.monotonic() - start > 5:
                    raise RuntimeError('RiderApp tab did not update')
                time.sleep(.002)
            tab_delays.append((time.monotonic() - start) * 1000)

    def expect(label, dark=False, absent=None, thumbnail=False, photo=False):
        deadline = time.monotonic() + 16
        text = ''
        while time.monotonic() < deadline and app.poll() is None:
            sp.run(['import', '-window', 'root', screenshot], env=env, check=True, timeout=5)
            text = sp.check_output(['tesseract', screenshot, 'stdout', '--psm', '11'],
                                   text=True, stderr=sp.DEVNULL, timeout=5)
            if 'Invariant Violation:' in log.read_text():
                raise RuntimeError(log.read_text()[:1200])
            screen = ' '.join(text.split())
            if re.search(label, screen, re.I) and not (absent and re.search(absent, screen, re.I)):
                if photo:
                    if sp.check_output(['magick', screenshot, '-crop', '1x1+120+315', '-depth', '8', 'rgb:-']) == bytes.fromhex('358adc'):
                        return
                elif thumbnail:
                    pixels = sp.check_output(['magick', screenshot, '-crop', '76x108+56+391', '-depth', '8', 'rgb:-'], timeout=5)
                    rgb = list(zip(pixels[0::3], pixels[1::3], pixels[2::3]))
                    if sum(max(color) < 110 for color in rgb) >= 1000 and sum(g > r + 25 and g > b + 5 for r, g, b in rgb) >= 100:
                        return
                elif not dark or sp.check_output(['magick', screenshot, '-crop', '1x1+5+5', '-depth', '8', 'rgb:-']) == bytes.fromhex('181b1a'):
                    return
            time.sleep(.15)
        raise RuntimeError(f'{package.name}: missing {label}, dark={dark}, thumbnail={thumbnail}: {text[:600]}\n{log.read_text()[:1200]}')

    def video_pixels(red=None):
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline and app.poll() is None:
            sp.run(['import', '-window', 'root', screenshot], env=env, check=True, timeout=5)
            pixels = sp.check_output(['magick', screenshot, '-crop', '220x160+260+180', '-depth', '8', 'rgb:-'], timeout=5)
            colors = zip(pixels[0::3], pixels[1::3], pixels[2::3])
            if red is None:
                if sum(max(rgb) < 65 for rgb in colors) > 32000:
                    return
            elif sum((r > 160 and g < 85) if red else (g > 150 and r < 70) for r, g, _ in colors) > 30000:
                return
            time.sleep(.1)
        raise RuntimeError(f'{package.name}: missing decoded remote video, red={red}: {log.read_text()[-1200:]}')

    with log.open('w') as out:
        app = sp.Popen([package/'start'], env=env, cwd=output, stdout=out, stderr=out)
        try:
            if scenario is imported_gallery:
                expect('Photo access needed')
                photos = Path(env['XDG_DATA_HOME'])/'unikit-desktop/dev.unikit.adfreegallery/Photos'
                photos.mkdir()
                sp.run(['magick', '-size', '64x64', 'xc:#358adc', photos/'sample.png'], check=True)
                (photos/'link.png').symlink_to(photos/'sample.png')
            yield click, expect, video_pixels
            if scenario is rider and (rounds or tab_stress or soak_seconds):
                samples = []
                tab_delays.clear()
                started = time.monotonic()
                for n in count(1):
                    if soak_seconds and n > 1:
                        time.sleep(2)
                    click(100, 567)
                    done = n == (rounds or tab_stress)
                    if tab_stress or soak_seconds:
                        click(300, 567)
                        elapsed = time.monotonic() - started
                        if soak_seconds:
                            done = elapsed >= soak_seconds
                        if n % 25 and not done and not (soak_seconds and n == 1):
                            continue
                        time.sleep(.3)
                        expect('Upcoming rides')
                    else:
                        rider(click, expect)
                    sample = memory_kib(app.pid)
                    samples.append(sample)
                    if tab_stress or soak_seconds:
                        print(f'RiderApp tabs={n} host RSS/PSS, Hermes RSS/PSS (KiB): {sample} elapsed={elapsed:.1f}s', flush=True)
                    if done:
                        break
                print(f'RiderApp: {len(tab_delays)} XTest to selected-tab pixels (ms) '
                      f'median={median(tab_delays):.1f}, range={min(tab_delays):.1f}..{max(tab_delays):.1f}')
                for metric, values in zip(('host RSS', 'host PSS', 'Hermes RSS', 'Hermes PSS'), zip(*samples)):
                    if None not in values:
                        print(f'RiderApp: {metric} (KiB) first={values[0]}, median={median(values)}, '
                              f'last={values[-1]}, peak={max(values)}', flush=True)
            close(lib, conn)
            if app.wait(timeout=8):
                raise RuntimeError(log.read_text()[-2400:])
        finally:
            if app.poll() is None:
                close(lib, conn)
                try:
                    app.wait(timeout=8)
                except sp.TimeoutExpired:
                    app.kill()
                    app.wait()
            lib.XCloseDisplay(conn)


def call_pair(packages, manual=False):
    with tempfile.TemporaryDirectory(prefix='unikit-call-') as folder, ExitStack() as stack:
        root = Path(folder)
        peers = []
        logs = []
        for name in ['AssignmentApp', 'PeerCall']:
            out = root/name
            out.mkdir(mode=0o700)
            env = dict(os.environ, DISPLAY=stack.enter_context(virtual_display(out)), UNIKIT_PEER_SOURCE='test', OMP_THREAD_LIMIT='1',
                       XDG_RUNTIME_DIR=folder, XDG_DATA_HOME=str(out/'data'), XDG_CACHE_HOME=str(out/'cache'),
                       XDG_CONFIG_HOME=str(out/'config'), LANG='en_US.UTF-8', LC_ALL='en_US.UTF-8')
            for key in ['WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'UNIKIT_DESKTOP_HOST', 'UNIKIT_PEER_LOCAL', 'UNIKIT_PEER_REMOTE']:
                env.pop(key, None)
            peers.append(stack.enter_context(session(packages[name], env, out)))
            logs.append(out/'host.log')
        (host, server, host_video), (join, client, client_video) = peers
        server('Host Mode')
        host(190, 372)
        server('Local Server Details')
        host(370, 385)
        server('Server Running')
        client('Join a call')
        join(210, 310)
        client('UniKit-8888')
        if manual:
            room = json.loads((root/'unikit-peer-8888.json').read_text())['roomId']
            if not re.fullmatch(r'[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}', room):
                raise RuntimeError('AssignmentApp room does not fit the PeerCall join form')
            join(100, 275, '127.0.0.1')
            join(160, 360, '\b' * 4 + '8888')
            join(510, 360, room.replace('-', '').lower())
            join(410, 535)
        else:
            join(160, 136)
        server('Client Connected')
        client('Connected to')
        for accept in (False, True):
            join(415, 498)
            server('Decline.*Accept')
            client('Ringing')
            host(590 if accept else 210, 492)
            if not accept:
                server('Client Connected')
                client('Connected to', absent='Ringing')
        host_video(True)
        client_video(False)
        host(250, 535)
        client_video()
        client(r'camera (?:i?s )?off')
        host(250, 535)
        client_video(False)
        for log, expected in zip(logs, (20, 10)):
            match = re.search(r'decoded Opus frame 10, positive crossings=(\d+)', log.read_text())
            if not match or abs(int(match[1]) - expected) > 1:
                raise RuntimeError(f'Expected remote tone at {expected * 50} Hz: {log.read_text()[-1200:]}')
        host(703, 534)
        server('Client Connected')
        client('Call ended')
        host(420, 380)
        server('Stopped', absent='Server Running')
        client('Disconnected')
    route = 'manual join' if manual else 'discovery'
    print(f'AssignmentApp ↔ PeerCall: {route}, decline, redial, Opus, H.264, camera off/on, hang up and disconnect passed', flush=True)


def hello(click, expect):
    expect('Welcome to React Native')


def rider(click, expect):
    expect('Current location')
    click(300, 567)
    expect('Upcoming rides')
    click(590, 232)
    expect('JFK Airport')


def rates(click, expect):
    amount = r'\d{1,3},\d{3}\.\d{2,8}\b'
    expect(fr'(?:{amount} US Dollar|US Dollar {amount})')
    click(500, 567)
    expect('Amount')
    click(700, 567)
    expect('Appearance')
    click(70, 152)
    expect('Appearance', dark=True)


def restored(click, expect):
    expect('US Dollar', dark=True)


def products(click, expect):
    expect('Essence Mascara', thumbnail=True)
    click(100, 100, 'chanel')
    expect('Chanel Coco Noir', absent='Essence Mascara')


def payments(click, expect):
    expect('Total Payments')
    click(591, 564)
    expect('All Transactions')


def gallery(click, expect):
    expect('Photo access needed')
    click(400, 335)
    expect(r'Photos\s+Albums', absent='access needed|Allow access')


def imported_gallery(click, expect):
    click(400, 335)
    expect('All Photos', absent='access needed|Allow access', photo=True)
    click(180, 563)
    expect('Photos', absent='All Photos|access needed')


def video(click, expect):
    expect('No Interface|Enable Wi-Fi')
    click(255, 538)
    expect('Host Local Server')
    expect('Awaiting Incoming Client')


def voice(click, expect):
    expect('No notes yet')
    expect('Tap the Capture Button')


def save_note(click, expect):
    expect('Notes saved')


def restored_note(click, expect):
    expect('Restored memo')
    expect('Desktop storage')


def denied_media(click, expect):
    expect('Camera & Microphone Permission Required')
    expect(r'Client Mode \(Caller\)')


def peer(click, expect):
    expect('Host a call|Host Mode')
    expect('Join a call|Join as Client')


def log_visit(click, expect):
    expect('No visits yet', absent='Storage issue')
    click(400, 555)
    expect('SHOP NAME')
    click(200, 205, 'sunmarket')
    click(166, 402)
    click(440, 340, wheel=22)
    expect(r'Save\s*visit')
    click(400, 510)
    restored_visit(click, expect)


def restored_visit(click, expect):
    expect('sunmarket', absent='Storage issue|No visits yet')
    expect('1 total')


additional = {
    'FieldVisit': ('6fbbb950c5876f49431ef916e0275f4d59b37aa1b5e0210d003f116ae5072083', log_visit),
    'ReactNativeBootcamp': ('75174b0eeb885e4e1a739f636ed1077e3a8ba520edbc4a55c6f6cd4f7df6c64a', products),
    'PaymentTrackerApp': ('b9c01d72c0832fb443d34703f77d117bf902bcb8606f0210f456a1a9adb889e5', payments),
    'AdFreeGallery': ('7908a5a62513a3dedb810c92d6de7f641fd51b4b1e4e9ab5c90907aee94db641', gallery),
    'videoCallApp': ('c15c5f0a136920e901e20ec499a2b166ea871f451488756d1e48d6c0a2d386c4', video),
    'VoiceNote': ('9b71ca407bff7c99daf954d6d00f30554e4d490c3b5cf9d08ba89b7cda198eb2', voice),
    'PeerCall': ('2414c47c3a518d774583a095f9ebbe11dfdbe014a90e42baba094c623add1ff0', peer),
    'AssignmentApp': ('df6a205eb80e6e33d7cb11e58efb30701518eda72a2714572c86d05809c6eb02', peer),
}


def check(project, name, scenarios, cycles, rounds, tab_stress, soak_seconds, plugin, keep_peer):
    with tempfile.TemporaryDirectory(prefix='unikit-original-') as folder:
        tmp = Path(folder)
        env = dict(os.environ, XDG_DATA_HOME=str(tmp/'data'),
                   XDG_CONFIG_HOME=str(tmp/'config'), LANG='en_US.UTF-8', LC_ALL='en_US.UTF-8')
        for key in ['WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'UNIKIT_DESKTOP_HOST']:
            env.pop(key, None)
        package = tmp/name
        cli = ['node', ROOT/'bin/unikit-engine.mjs']
        options = ['--engine', 'clay']
        notes_plugin = plugin == 'notes'
        if plugin:
            project = shutil.copytree(project, tmp/'app', symlinks=True)
            packages = plugin.split(',')
            if (project/'node_modules').is_symlink():
                raise RuntimeError('Expected a local node_modules directory')
            for item in packages:
                source = ROOT/'examples'/('rustra-' + item)
                dest = project/'node_modules'/('unikit-rustra-' + item)
                if item == 'sqlite-op':
                    dest.symlink_to(source)
                else:
                    shutil.copytree(source, dest, ignore=shutil.ignore_patterns('target', 'Cargo.lock'))
            manifest = project/'package.json'
            if manifest.is_symlink():
                raise RuntimeError('Expected a local package.json')
            pkg = json.loads(manifest.read_text())
            names = ['unikit-rustra-' + item for item in packages]
            for item in names:
                pkg.setdefault('devDependencies', {})[item] = '1.0.0'
            manifest.write_text(json.dumps(pkg))
            options = ['--engine', 'clay', '--rustra-plugin', ','.join(names)]
            if notes_plugin:
                with (project/'notes-check.js').open('xb') as entry:
                    entry.write((ROOT/'test/clay/notes-check.js').read_bytes())
                scenarios = [voice, save_note, restored_note]
            elif plugin == 'netinfo' and name == 'fieldvisit':
                scenarios = [log_visit, restored_visit]
            elif plugin == 'gallery':
                scenarios = [imported_gallery]
            elif plugin == 'peer':
                for key in ['UNIKIT_PEER_SOURCE', 'UNIKIT_PEER_LOCAL', 'UNIKIT_PEER_REMOTE']:
                    env.pop(key, None)
                env['XDG_RUNTIME_DIR'] = str(tmp)
                if name == 'assignmentapp':
                    scenarios = [denied_media, peer]
        plan = json.loads(sp.check_output([*cli, 'doctor', project, *options], env=env))
        if plan['runtime'] != 'hermes-fabric' or plan['bridge'] != 'rustra':
            raise RuntimeError(f'Unexpected runtime for {name}')
        build = [*cli, 'package', project, *options, '--id', f'dev.unikit.{name}']
        try:
            sp.run([*build, '--output', package], check=True, env=env)
            package = package.rename(tmp/f'Moved {name}')
            if notes_plugin:
                sp.run([*build, '--entry', 'notes-check.js', '--output', tmp/'seed'], check=True, env=env)
        finally:
            if plugin and not plan['hostBuilt']:
                shutil.rmtree(ROOT/'.build/rustra-plugins'/plan['pluginKey'], ignore_errors=True)
        for cycle in range(cycles):
            env['XDG_DATA_HOME'] = str(tmp/f'data-{cycle}')
            for scenario in scenarios:
                with virtual_display(tmp) as display:
                    target = tmp/'seed' if scenario is save_note else package
                    run_env = dict(env, DISPLAY=display, XDG_CACHE_HOME=str(tmp/'cache'))
                    if scenario is peer and plugin == 'peer':
                        run_env['UNIKIT_PEER_SOURCE'] = 'test'
                    with session(target, run_env, tmp, scenario, rounds, tab_stress, soak_seconds) as (click, expect, _):
                        scenario(click, expect)
                print(f'{name} {cycle + 1}/{cycles}: {scenario.__name__} passed', flush=True)
        if keep_peer:
            package.rename(keep_peer)


parser = argparse.ArgumentParser()
parser.add_argument('projects', type=Path, nargs='*', metavar='APP')
parser.add_argument('--corpus', type=Path, help='JSON mapping of pinned additional cases to installed project paths')
parser.add_argument('--additional', type=Path, nargs='+', default=[], metavar='APP')
parser.add_argument('--notes-plugin', action='store_true')
parser.add_argument('--app-plugins', action='store_true')
parser.add_argument('--cycles', type=int, default=1)
trips = parser.add_mutually_exclusive_group()
trips.add_argument('--round-trips', type=int, default=0)
trips.add_argument('--tab-stress', type=int, default=0)
trips.add_argument('--soak-seconds', type=int, default=0)
args = parser.parse_args()
if args.cycles < 1 or min(args.round_trips, args.tab_stress, args.soak_seconds) < 0 or args.soak_seconds > 86400:
    parser.error('Expected positive cycles and non-negative round trips')
projects = [p.resolve(strict=True) for p in args.projects]
if len(projects) != 3 and (projects or not args.corpus or args.additional):
    parser.error('Provide the three reference apps or --corpus')
cases = [(projects[0], 'hello', [hello]), (projects[1], 'rider', [rider]), (projects[2], 'rates', [rates, restored])] if projects else []
for project in args.additional:
    project = project.resolve(strict=True)
    name = json.loads((project/'app.json').read_text())['name']
    if name not in additional or any(case[1] == name for case in cases):
        parser.error(f'Unknown or duplicate project: {name}')
    cases.append((project, name, [additional[name][1]]))


extra = {}
if args.corpus:
    from originals_extra import corpus, verify_source
    if not args.app_plugins:
        parser.error('--corpus requires explicit --app-plugins approval')
    extra = corpus(args.corpus)
    cases.extend((case['project'], name, case['tests']) for name, case in extra.items())


def verify_inputs():
    if projects:
        verify_apps(*projects)
    for project, name, _ in cases:
        if name in extra:
            verify_source(project, extra[name]['sha256'])
        elif name in additional:
            verify(project, additional[name][0])


verify_inputs()
failures = []
peer_dir = tempfile.TemporaryDirectory(prefix='unikit-peers-')
peers = {name: Path(peer_dir.name)/name for _, name, _ in cases if args.app_plugins and name in ('PeerCall', 'AssignmentApp')}
try:
    for project, name, scenarios in cases:
        try:
            plugins = {'FieldVisit': 'netinfo', 'AdFreeGallery': 'gallery', 'VoiceNote': 'notes', 'PeerCall': 'peer', 'AssignmentApp': 'peer'}
            selected = plugins.get(name) if args.app_plugins else 'notes' if args.notes_plugin and name == 'VoiceNote' else None
            if name in extra:
                selected = extra[name].get('plugins')
            check(project, name.lower(), scenarios, args.cycles, args.round_trips, args.tab_stress, args.soak_seconds, selected, peers.get(name))
        except (RuntimeError, sp.SubprocessError) as error:
            print(f'{name} FAILED: {error}', file=sys.stderr, flush=True)
            failures.append(name)
    if len(peers) == 2 and all(path.exists() for path in peers.values()):
        try:
            call_pair(peers)
            call_pair(peers, manual=True)
        except (RuntimeError, sp.SubprocessError) as error:
            print(f'Call pair FAILED: {error}', file=sys.stderr, flush=True)
            failures.extend(peers)
finally:
    peer_dir.cleanup()
    verify_inputs()
if failures:
    sys.exit(f'Failed {len(failures)}/{len(cases)}: {", ".join(failures)}')
