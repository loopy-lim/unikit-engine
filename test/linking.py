import ctypes as c
import hashlib
import json
import os
from pathlib import Path
import re
import resource
import shutil
import socket
import subprocess as sp
import tempfile
import time
from smoke import ROOT, focus_window, restart_surface, smoke

CLI = ROOT/'bin/unikit-desktop.mjs'
DETAIL = 'demo://detail/73?q=%ED%95%9C#reply'
INBOX = 'demo://inbox/한글'


def send(project, url, *, stdin=False, accepted=True, options=()):
    result = sp.run([CLI, 'link', project, *options, '--url', '-' if stdin else url],
                    input=url + '\n' if stdin else '', capture_output=True, text=True, timeout=6)
    if (result.returncode == 0) != accepted or url in result.stdout + result.stderr:
        raise RuntimeError(f'Unexpected link sender response (expected queued={accepted}, status={result.returncode})')
    if accepted and result.stdout.strip() != 'URL queued':
        raise RuntimeError('Missing enqueue acknowledgement')


def exercise(project, launch, enabled):
    def interact(out, lib, conn, env, app):
        xt = c.CDLL('libXtst.so.6')
        focus_window(lib, conn)
        log = out/'host.log'

        def wait(count, events):
            end = time.monotonic() + 4
            expected = f'Launch {launch} listeners={count} received={events}'
            while app.poll() is None and time.monotonic() < end:
                trace = log.read_text(errors='replace')
                states = re.findall(r'^presented 800x600 (Launch .*?)$', trace, re.M)
                if states and states[-1] == expected:
                    return
                time.sleep(.03)
            raise RuntimeError(f'Missing {expected}: {log}')

        def toggle(count, events):
            xt.XTestFakeMotionEvent(conn, -1, 90, 104, 0)
            for down in (1, 0):
                xt.XTestFakeButtonEvent(conn, 1, down, 0)
            lib.XSync(conn, 0)
            wait(count, events)

        wait(2, '-')
        if not enabled:
            send(project, DETAIL, accepted=False)
            wait(2, '-')
            print('Linking: no implicit listener OK', flush=True)
            return
        send(project, DETAIL, options=['--app', 'Other'], accepted=False)
        send(project, DETAIL, options=['--entry', 'other.js'], accepted=False)
        send(project, 'https://example.org/inbox', accepted=False)
        with socket.socket(socket.AF_UNIX) as peer:
            peer.settimeout(2)
            peer.connect(endpoint(project))
            try:
                peer.sendall(DETAIL.encode())
                peer.shutdown(socket.SHUT_WR)
                if peer.recv(1) == b'\x01':
                    raise RuntimeError('Unrecognized executable accepted')
            except (BrokenPipeError, ConnectionResetError):
                pass
        send(project, DETAIL)
        wait(2, 'BD')
        toggle(1, 'BD')
        send(project, INBOX, stdin=True)
        wait(1, 'BDI')
        toggle(0, 'BDI')
        send(project, INBOX, accepted=False)
        toggle(2, 'BDI')
        send(project, DETAIL, stdin=True)
        wait(2, 'BDIBD')
        if any(raw in log.read_text(errors='replace') for raw in [INBOX, DETAIL]):
            raise RuntimeError('Live URL leaked to host log')
        sp.run(['import', '-window', 'root', out/'link-received.png'], env=env, check=True, timeout=5)
        print(f'Linking: {launch} unchanged, listener lifecycle, scheme and peer isolation OK', flush=True)
    return interact


def target(project, entry='index.js'):
    identity = json.dumps([str(project.resolve()), 'Links', entry], ensure_ascii=False, separators=(',', ':')).encode()
    return hashlib.sha256(identity).hexdigest()


def endpoint(project):
    return f'\0unikit.url.{os.geteuid()}.{target(project)}'


def restart(out, lib, conn, env, app):
    window = focus_window(lib, conn)
    log = out/'host.log'
    host = env['UNIKIT_DESKTOP_HOST'] if 'UNIKIT_DESKTOP_HOST' in env else ROOT/'.build/runtime/rn-host'
    if not Path(f'/proc/{app.pid}/exe').samefile(host):
        raise RuntimeError('Not the standalone test host')

    def native(raw, accepted=True, *args):
        result = sp.run([host, 'link', *args], input=raw, env=env, capture_output=True, timeout=4)
        if result.returncode != int(not accepted) or result.stdout or result.stderr:
            raise RuntimeError(f'Unexpected native link status {result.returncode}, expected queued={accepted}: {log}')

    def wait(marker, start):
        until = time.monotonic() + 4
        while app.poll() is None and time.monotonic() < until:
            if marker + '\n' in log.read_text(errors='replace')[start:]:
                return
            time.sleep(.01)
        raise RuntimeError(f'Missing {marker}: {log}')

    prefix = 'presented 800x600 Link restart '
    for epoch in (1, 2, 3):
        start = 0
        if epoch > 1:
            start = len(log.read_text(errors='replace'))
            restart_surface(lib, conn, app, log, epoch)
        wait(prefix + '-', start)
        if epoch == 1:
            for raw in (b'demo://bad%xx', b'bad', b'https://example.org/inbox', b'demo://user:pwd@example.org',
                        b'demo://hello\x00', b'demo://hello\n', b'demo://\xff', b'demo:' + b'x' * 8188):
                native(raw, False)
            native(DETAIL.encode(), False, 'extra')
            soft, hard = resource.prlimit(app.pid, resource.RLIMIT_NOFILE)
            try:
                resource.prlimit(app.pid, resource.RLIMIT_NOFILE, (1, hard))
                native(b'demo://unavailable', False)
            finally:
                resource.prlimit(app.pid, resource.RLIMIT_NOFILE, (soft, hard))
            native(DETAIL.encode())
            wait(prefix + 'D', start)
            xt = c.CDLL('libXtst.so.6')
            xt.XTestFakeMotionEvent(conn, -1, 90, 104, 0)
            for down in (1, 0):
                xt.XTestFakeButtonEvent(conn, 1, down, 0)
            lib.XSync(conn, 0)
            wait('Link owner busy', start)
            for index in range(33):
                native(b'demo://stale', index < 32)
            wait(prefix + 'R', start)
        native(DETAIL.encode())
        wait(prefix + ('RD' if epoch == 1 else 'D'), start)
        sp.run(['import', '-window', 'root', out/f'link-epoch-{epoch}.png'], env=env, check=True, timeout=5)

    def closed():
        trace = log.read_text(errors='replace')
        stops = re.findall(r'^Stopped epoch=(\d+) pending=0 retainedEmitters=0$', trace, re.M)
        states = re.findall('^' + prefix + '(.*)$', trace, re.M)
        if stops != ['1', '2', '3'] or any('?' in state for state in states) or DETAIL in trace:
            raise RuntimeError(f'Incorrect restart delivery or shutdown: {log}')
        native(DETAIL.encode(), False)
        print('Linking standalone AOT: file descriptor recovery, queue limit, stale sessions and three surfaces OK')
    return window, closed


with tempfile.TemporaryDirectory(prefix='unikit-linking-') as temp:
    project = Path(temp)/'app'
    project.mkdir()
    cache = Path(temp)/'cache'
    os.environ.update(XDG_CACHE_HOME=str(cache), FB_INITIAL_URL='ignored://inherited',
                      FB_LINK_TARGET=target(project), FB_LINK_SCHEME='demo')
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(ROOT/'test/linking/index.js', project/'index.js')
    (project/'other.js').write_text("import './index';")
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"Links"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    detail = 'demo://detail/42?q=%ED%95%9C#reply'
    for command in ('dev', 'aot'):
        smoke(command, str(project), 'Launch detail', exercise(project, 'detail', True),
              options=['--url', detail, '--listen-urls', 'demo'])
        send(project, DETAIL, accepted=False)
    manifests = list((cache/'unikit-desktop').rglob('manifest.json'))
    if len(manifests) != 1 or any(value in manifests[0].read_text() for value in [detail, DETAIL, INBOX, 'FB_LINK_', 'demo']):
        raise RuntimeError('Invalid per-launch manifest')
    smoke('run', str(project), 'Launch inbox', exercise(project, 'inbox', True),
          options=['--url', 'https://example.org/inbox', '--listen-urls', 'demo'])
    smoke('run', str(project), 'Launch none', exercise(project, 'none', False))
    with socket.socket(socket.AF_UNIX) as fake:
        fake.settimeout(2)
        fake.bind(endpoint(project))
        fake.listen(1)
        send(project, INBOX, stdin=True, accepted=False)
        peer, _ = fake.accept()
        with peer:
            peer.settimeout(2)
            if peer.recv(1):
                raise RuntimeError('Link disclosed to an unrecognized receiver')
    print('Linking: stopped listener and unrecognized receiver rejected OK')
    shutil.copyfile(ROOT/'test/linking/restart.js', project/'restart.js')
    options = ['--entry', 'restart.js']
    sp.run([CLI, 'build', project, *options], check=True, timeout=60, stdout=sp.DEVNULL)
    smoke('standalone', str(project), 'Link restart', restart, options=options,
          standalone_env={'FB_LINK_TARGET': target(project, 'restart.js'), 'FB_LINK_SCHEME': 'demo'})
