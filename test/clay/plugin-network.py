from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from threading import Thread
import os
from pathlib import Path
import subprocess as sp
import sys
import time

namespace = os.readlink('/proc/self/ns/net')
if len(sys.argv) == 3:
    os.execvp('unshare', ['unshare', '-Urn', sys.executable, '-B', *sys.argv, namespace])
package, tmp = map(Path, sys.argv[1:3])
if len(sys.argv) != 4 or namespace == sys.argv[3] or os.getuid() != 0:
    raise RuntimeError('Run only in a private user and network namespace')


def ip(*args):
    sp.run(['ip', *args], check=True)


ip('link', 'set', 'lo', 'up')
ip('link', 'add', 'nettest', 'type', 'veth', 'peer', 'name', 'testpeer')
ip('link', 'set', 'testpeer', 'up')
ip('link', 'set', 'nettest', 'up')
ip('addr', 'add', '192.0.2.2/24', 'dev', 'nettest')
class Probe(BaseHTTPRequestHandler):
    def do_HEAD(self):
        self.send_response(204 if self.path.partition('?')[0] == '/probe' else 404)
        self.end_headers()


log = tmp/'network.log'
with log.open('wb') as out, HTTPServer(('127.0.0.1', 19978), Probe) as server:
    Thread(target=server.serve_forever, daemon=True).start()
    app = sp.Popen([package/'unikit-hermes', 'LinkDemo', package, tmp/'network.sqlite'], stdin=sp.PIPE,
                   stdout=sp.DEVNULL, stderr=out, env=dict(os.environ, UNIKIT_ENGINE_APP_DATA=str(tmp),
                                                  UNIKIT_DESKTOP_XHR_LOOPBACK_PORT=str(server.server_port)))
    try:
        def expect(marker, offset):
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline and app.poll() is None:
                app.stdin.write((json.dumps(dict(type='size', width=400, height=400, scale=1, dark=False)) + '\n').encode())
                app.stdin.flush()
                time.sleep(.1)
                if marker in log.read_bytes()[offset:]:
                    return log.stat().st_size
            raise RuntimeError(log.read_text()[-1500:])

        start = expect(b'LINK=none:false', 0)
        ip('route', 'add', 'default', 'dev', 'nettest')
        start = expect(b'LINK=other:true:true', start)
        ip('route', 'del', 'default', 'dev', 'nettest')
        expect(b'LINK=none:false', start)
        app.stdin.close()
        if app.wait(timeout=10):
            raise RuntimeError(log.read_text()[-1500:])
    finally:
        server.shutdown()
        if app.poll() is None:
            app.kill()
            app.wait()
print('NetInfo: no route → isolated default route → no route passed')
