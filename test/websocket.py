import json
import os
import re
import select
import shutil
import subprocess as sp
import tempfile
import time
from pathlib import Path
from smoke import ROOT, focus_window, restart_surface, smoke

FIXTURE = Path(__file__).with_name('websocket')
PORT = 'UNIKIT_DESKTOP_WS_LOOPBACK_PORT'
SERVED = ['a', 'b', 'bye', 'bytes', 'duplex', 'hello', 'plain', 'proto', 'text', 'views']
PASSED = 'PASS native connecting pair duplex protocol unicode binary views close denied'


def journal():
    data = log.read_bytes()
    if not data.endswith(b'\n') and data:
        return None
    return [json.loads(line) for line in data.splitlines()]


def matches(epoch, drained):
    if server.poll() is not None:
        raise RuntimeError('WebSocket fixture server exited')
    events = journal()
    if events is None:
        return False
    live, served, closed, peak = set(), {}, set(), 0
    for event in events[mark:]:
        kind = event['op']
        key = event.get('id')
        if event['role'] != 'loop':
            raise RuntimeError('WebSocket connected to the decoy')
        if kind == 'link' and key not in live and key not in served:
            live.add(key)
            peak = max(peak, len(live))
        elif kind == 'serve' and key in live and key not in served:
            served[key] = event['name']
        elif kind == 'closed' and key in served and key not in closed:
            closed.add(key)
        elif kind == 'down' and key in live and key in served and event['wire'] > 0:
            live.remove(key)
        else:
            raise RuntimeError('Invalid WebSocket traffic or server lifecycle')
    if not epoch:
        return len(events) == mark
    expected = sorted([*SERVED, *(['pending'] * epoch)])
    remaining = set() if drained else {max(served, default=0)}
    return (sorted(served.values()) == expected and peak >= 2 and live == remaining
            and closed == served.keys() - live and all(served.get(key) == 'pending' for key in live))


def check_trace(out):
    trace = (out/'host.log').read_text(errors='replace')
    if any(secret in trace for secret in ('privateMarker', 'privateBodyMarker')):
        raise RuntimeError('Connection contents in diagnostics')
    return re.findall(r'^presented 800x600 A Sockets (.*)$', trace, re.M)


def observe(out, lib, conn, env, app):
    for epoch in range(1, epochs+1) if epochs else (0,):
        if epoch > 1:
            focus_window(lib, conn)
            restart_surface(lib, conn, app, out/'host.log', epoch)
        target = 'denied' if not epoch else PASSED if epoch == 1 else f'restart {epoch}'
        deadline = time.monotonic() + (16 if epoch == 1 else 5)
        while app.poll() is None and time.monotonic() < deadline:
            frames = check_trace(out)
            if frames and frames[-1].startswith('FAIL '):
                raise RuntimeError(f'WebSocket {frames[-1]}: {out}')
            if frames and frames[-1] == target and matches(epoch, False):
                break
            time.sleep(.04)
        else:
            raise RuntimeError(f'WebSocket state or wire mismatch at epoch {epoch}: {out}')
        if epoch <= 1:
            name = 'pass' if epoch else 'denied'
            picture = out/f'websocket-{name}.png'
            sp.run(['import', '-window', 'root', picture], env=env, check=True, timeout=5)
            image = sp.check_output(['magick', picture, '-resize', '200%', 'png:-'], timeout=5)
            text = sp.check_output(['tesseract', 'stdin', 'stdout', '--psm', '11'], input=image,
                                   stderr=sp.DEVNULL, timeout=5).decode()
            if name not in text.lower().split():
                raise RuntimeError(f'Wrong rendered WebSocket result: {out}')

    def shutdown():
        check_trace(out)
        trace = (out/'host.log').read_text(errors='replace')
        if trace.count('TurboModule WebSocketModule: installed') != 1:
            raise RuntimeError('Expected one WebSocketModule per host')
        deadline = time.monotonic()+2
        while not matches(epochs, True):
            if time.monotonic() >= deadline:
                raise RuntimeError(f'Unexpected traffic or WebSocket still connected: {out}')
            time.sleep(.04)
    return None, shutdown


os.environ.pop(PORT, None)
with tempfile.TemporaryDirectory(prefix='unikit-websocket-') as tmp:
    project = Path(tmp)/'app'
    project.mkdir()
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(FIXTURE/'index.js', project/'index.js')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"Sockets"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile', '--backend=copyfile'], cwd=project, check=True, stdout=sp.DEVNULL, timeout=900)
    log = Path(tmp)/'connections.jsonl'
    log.touch()
    server = sp.Popen(['node', FIXTURE/'server.cjs', project, log], stdin=sp.DEVNULL, stdout=sp.PIPE, stderr=sp.DEVNULL)
    try:
        if not select.select([server.stdout], [], [], 10)[0]:
            raise RuntimeError('WebSocket fixture server did not start')
        ports = json.loads(server.stdout.readline())
        server.stdout.close()
        if set(ports) != {'loop', 'other'} or ports['loop'] == ports['other']:
            raise RuntimeError('Invalid WebSocket fixture ports')
        (project/'base.js').write_text('export default '+json.dumps({name: f'ws://127.0.0.1:{port}' for name, port in ports.items()}))
        os.environ[PORT] = str(ports['loop'])
        for mode, epochs in [('dev', 1), ('aot', 1), ('run', 1), ('standalone', 3), ('run', 0)]:
            if not epochs:
                del os.environ[PORT]
            mark = len(journal())
            smoke(mode, str(project), 'Sockets', observe)
            if epochs:
                print(f'{mode} RN WebSocket: concurrent sockets, protocol, UTF-8, binary views, close and port denial OK')
                if epochs == 3:
                    print('Standalone WebSocket: three surfaces, listeners retired and old connections closed OK')
            else:
                print('Cleartext WebSocket denied without a TCP connection OK')
    finally:
        if server.poll() is None:
            server.terminate()
        try:
            server.wait(timeout=5)
        except sp.TimeoutExpired:
            server.kill()
            server.wait()
