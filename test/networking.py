from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import select
import shutil
import subprocess as sp
import tempfile
from threading import Event, Thread
import time
from smoke import ROOT, focus_window, restart_surface, smoke

QUERY = 'fixture=privateMarker'
TYPE = 'text/plain; charset=UTF-8'
RAW = 'a한글😀z'.encode()
SPLITS = (0, 2, 9, len(RAW))
STREAM = [RAW[a:b] for a, b in zip(SPLITS, SPLITS[1:])]
POSTED = '한글 post 😀'
CANCEL = [f'{i}2345678'.encode() for i in range(8)]
SIMPLE = {
    'unicode': (200, TYPE, '한글😀 응답', [('X-Fixture', 'network-1'), ('Set-Cookie', 'fixture=privateMarker')]),
    'missing': (404, TYPE, '없는 경로', []),
    'json': (200, 'application/json; charset=UTF-8', '{"count":3,"items":["한글","😀"],"ok":true}', []),
    'fresh': (200, TYPE, '새 요청', []),
}
EXPECTED = [('GET', 'unicode'), ('GET', 'missing'), ('GET', 'json'), ('GET', 'bytes'), ('POST', 'echo'), ('PUT', 'upload'), ('GET', 'stream'),
            ('GET', 'slow'), ('GET', 'cancel'), ('GET', 'fresh'), ('GET', 'pending')]
PASSED = 'PASS unicode 404 json binary post upload stream timeout cancel fresh denied'
FINAL = re.compile(r'^(PASS .*|denied|FAIL .*)$')
assert len(RAW) == 12 and all(0x80 <= RAW[at] < 0xc0 for at in SPLITS[1:-1])


class Loopback(BaseHTTPRequestHandler):
    disable_nagle_algorithm = True

    def log_message(self, *args):
        pass

    def head(self, status, length, mime=TYPE, extra=()):
        self.send_response(status)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(length))
        for name, value in extra:
            self.send_header(name, value)
        self.end_headers()

    def departed(self, seconds):
        ready, _, _ = select.select([self.connection], [], [], seconds)
        return bool(ready) and self.connection.recv(1) == b''


class Handler(Loopback):
    def do_GET(self):
        self.answer()

    do_POST = do_PUT = do_PATCH = do_DELETE = do_HEAD = do_OPTIONS = do_GET

    def answer(self):
        name, _, query = self.path[1:].partition('?')
        done = closed.get(name)
        if name == 'pending':
            done = Event()
            pending.append(done)
        try:
            self.serve(name, query, done)
        except ConnectionError:
            if done:
                done.set()
        except TimeoutError:
            problems.append('server timeout')

    def serve(self, name, query, done):
        requests.append((self.command, name if name in allowed else 'unexpected'))
        if query != QUERY or self.headers.get('Host') != f'127.0.0.1:{port}':
            problems.append('request line or Host')
        if any(key in self.headers for key in ('Cookie', 'Authorization', 'Proxy-Authorization')):
            problems.append('unexpected credentials')
        if name in SIMPLE:
            status, mime, text, extra = SIMPLE[name]
            body = text.encode()
            self.head(status, len(body), mime, extra)
            self.wfile.write(body)
        elif name == 'bytes':
            self.head(200, 5, 'application/octet-stream')
            self.wfile.write(bytes([0, 1, 127, 128, 255]))
        elif name in ('echo', 'upload'):
            expected = POSTED.encode() if name == 'echo' else bytes([0, 255, 128])
            self.connection.settimeout(2)
            body = self.rfile.read(len(expected)) if self.headers.get('Content-Length') == str(len(expected)) else b''
            if body != expected or (name == 'echo' and self.headers.get('Content-Type') != TYPE):
                problems.append('echo body or type')
            self.head(200, len(body), TYPE if name == 'echo' else 'application/octet-stream')
            self.wfile.write(body)
        elif name == 'stream':
            self.head(200, len(RAW))
            for piece in STREAM:
                self.wfile.write(piece)
                time.sleep(.2)
        elif name == 'cancel':
            self.head(200, sum(map(len, CANCEL)))
            for piece in CANCEL:
                self.wfile.write(piece)
                if self.departed(.15):
                    closed['cancel'].set()
                    return
        elif done:
            self.head(200, 4)
            if self.departed(8):
                done.set()
            else:
                problems.append('late disconnect')
        else:
            self.head(404, 0)


class Decoy(Loopback):
    def do_GET(self):
        other_requests.append(self.command)
        self.head(200, 9)
        self.wfile.write(b'forbidden')

    do_POST = do_PUT = do_PATCH = do_DELETE = do_HEAD = do_OPTIONS = do_GET


def frames(out):
    trace = (out/'host.log').read_text(errors='replace')
    if 'privateMarker' in trace:
        raise RuntimeError('Request URL in diagnostics')
    return re.findall(r'^presented 800x600 A Networking (.*)$', trace, re.M)


def success(out, lib, conn, env, app):
    deadline = time.monotonic()+14
    seen = []
    while app.poll() is None and time.monotonic() < deadline:
        seen = frames(out)
        if seen and FINAL.match(seen[-1]):
            if seen[-1] != PASSED:
                break
            if requests == EXPECTED and len(pending) == 1 and not pending[0].is_set() and all(e.is_set() for e in closed.values()):
                result = out/'networking-pass.png'
                sp.run(['import', '-window', 'root', result], env=env, check=True, timeout=5)
                enlarged = sp.check_output(['magick', result, '-resize', '200%', 'png:-'], timeout=5)
                text = sp.check_output(['tesseract', 'stdin', 'stdout', '--psm', '11'], input=enlarged,
                                       stderr=sp.DEVNULL, timeout=5).decode()
                (out/'result.txt').write_text(text)
                if 'PASS' not in text.split():
                    raise RuntimeError(f'Success view without PASS: {out}')
                print(f'{mode} XHR text, headers, 404, JSON, ArrayBuffer, POST, binary PUT, incremental UTF-8, timeout, abort, recovery and port denial OK', flush=True)
                return
        time.sleep(.04)
    raise RuntimeError(f'Unexpected networking lifecycle: {seen[-1:]} {requests} {other_requests} {problems} '
                       f'{[name for name in closed if closed[name].is_set()]}: {out}')


def restart(out, lib, conn, env, app):
    success(out, lib, conn, env, app)
    for epoch in (2, 3):
        focus_window(lib, conn)
        restart_surface(lib, conn, app, out/'host.log', epoch)
        if not pending[epoch - 2].wait(2):
            raise RuntimeError('Prior socket survived restart')
        deadline = time.monotonic() + 3
        while app.poll() is None and time.monotonic() < deadline:
            seen = frames(out)
            if seen and seen[-1] == f'restart {epoch}' and requests == EXPECTED + [('GET', 'pending')] * (epoch - 1):
                break
            time.sleep(.03)
        else:
            raise RuntimeError(f'XHR retirement or resume failed at epoch {epoch}: {out}')
        if len(pending) != epoch or pending[-1].is_set():
            raise RuntimeError('New socket not active')
    print('Standalone XHR: three surfaces, retry and unmount listeners retired, new sockets OK')


def denied(out, lib, conn, env, app):
    deadline = time.monotonic()+8
    seen = []
    while app.poll() is None and time.monotonic() < deadline:
        seen = frames(out)
        if seen and FINAL.match(seen[-1]):
            if seen[-1] == 'denied' and not requests and not other_requests and not problems:
                sp.run(['import', '-window', 'root', out/'networking-denied.png'], env=env, check=True, timeout=5)
                print('Cleartext XHR denied by default OK', flush=True)
                return
            break
        time.sleep(.04)
    raise RuntimeError(f'Unexpected cleartext denial: {seen[-1:]} {requests} {other_requests} {problems}: {out}')


allowed = {name for _, name in EXPECTED}
with tempfile.TemporaryDirectory(prefix='unikit-networking-') as tmp:
    project = Path(tmp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(Path(__file__).with_name('networking')/'index.js', project/'index.js')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"Networking"}')
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile', '--backend=copyfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server, ThreadingHTTPServer(('127.0.0.1', 0), Decoy) as decoy:
        port = server.server_port
        (project/'base.js').write_text('export default '+json.dumps(
            {'loop': f'http://127.0.0.1:{port}', 'other': f'http://127.0.0.1:{decoy.server_port}'}))
        os.environ['UNIKIT_DESKTOP_XHR_LOOPBACK_PORT'] = str(port)
        threads = [Thread(target=listen.serve_forever) for listen in (server, decoy)]
        for thread in threads:
            thread.start()
        try:
            for mode in ('dev', 'aot', 'run', 'standalone'):
                requests, other_requests, problems = [], [], []
                closed = {name: Event() for name in ('slow', 'cancel')}
                pending = []
                smoke(mode, str(project), 'Networking', restart if mode == 'standalone' else success)
                if not pending[-1].wait(2):
                    raise RuntimeError('In-flight XHR connection survived shutdown')
                extra = [('GET', 'pending')] * 2 if mode == 'standalone' else []
                if requests != EXPECTED + extra or other_requests or problems:
                    raise RuntimeError(f'Server view of {mode}: {requests} {other_requests} {problems}: {project}')
            del os.environ['UNIKIT_DESKTOP_XHR_LOOPBACK_PORT']
            requests, other_requests, problems = [], [], []
            smoke('run', str(project), 'Networking', denied)
            if requests or other_requests:
                raise RuntimeError('Unapproved cleartext HTTP transfer')
        finally:
            for listen in (server, decoy):
                listen.shutdown()
            for thread in threads:
                thread.join()
