import os
from pathlib import Path
import re
import shutil
import socket
import subprocess as sp
import sys
import tempfile
from smoke import ROOT, smoke


def inspect(out, lib, conn, env, app):
    log = (out/'host.log').read_text(errors='replace')
    port, = re.findall(r'^JS inspector: 127\.0\.0\.1:(\d+) ', log, re.M)
    debugger = sp.Popen(['timeout', '15s', 'node', '--input-type=module', '-e', '''
        import assert from 'node:assert/strict';
        import { on, once } from 'node:events';
        const origin = `http://127.0.0.1:${process.argv[1]}`;
        const denied = await fetch(`${origin}/json/list`, { headers: { Origin: 'https://example.invalid' } });
        assert.equal(denied.ok, false);
        const [target] = await (await fetch(`${origin}/json/list`)).json();
        const url = new URL(target.webSocketDebuggerUrl);
        assert.equal(`http://${url.host}`, origin);
        const ws = new WebSocket(url);
        await once(ws, 'open');
        async function call(id, method, params = {}) {
            const messages = on(ws, 'message', { close: ['close'] });
            ws.send(JSON.stringify({id, method, params}));
            for await (const [message] of messages) {
                const reply = JSON.parse(message.data);
                if (reply.id !== id) continue;
                assert.equal(reply.error, undefined);
                return reply.result;
            }
            throw new Error(`Inspector closed during ${method}`);
        }
        await call(1, 'Runtime.enable');
        await call(2, 'Debugger.enable');
        const {result} = await call(3, 'Runtime.evaluate', {
            expression: 'globalThis.__DEV__ && globalThis.nativeModuleProxy.DeviceInfo.getConstants().Dimensions.windowPhysicalPixels.width',
            returnByValue: true,
        });
        assert.equal(result.value, 800);
        console.log('attached');
        await once(ws, 'close');
    ''', port], stdout=sp.PIPE)
    if debugger.stdout.readline() != b'attached\n':
        raise RuntimeError(f'Inspector attachment failed: {debugger.wait()}')

    def closed():
        if debugger.wait(timeout=16) != 0:
            raise RuntimeError('Inspector client did not disconnect when the window closed')
        with socket.socket() as client:
            client.settimeout(1)
            if client.connect_ex(('127.0.0.1', int(port))) == 0:
                raise RuntimeError('Inspector port remained open after shutdown')

    return None, closed


if len(sys.argv) == 1:
    with tempfile.TemporaryDirectory(prefix='unikit-inspector-') as temp:
        project = Path(temp)
        for name in ('package.json', 'bun.lock'):
            shutil.copyfile(ROOT/'runtime/js'/name, project/name)
        (project/'app.json').write_text('{"name":"Inspect"}')
        (project/'index.js').write_text('''
            import React from 'react';
            import {AppRegistry, Text} from 'react-native';
            AppRegistry.registerComponent('Inspect', () => () => <Text style={{fontSize: 24}}>Inspect ready</Text>);
        ''')
        sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
        sp.run(['unshare', '--user', '--map-root-user', '--net', sys.executable, '-B', __file__, temp,
                os.readlink('/proc/self/ns/net')], check=True)
else:
    if os.readlink('/proc/self/ns/net') == sys.argv[2] or socket.if_nameindex() != [(1, 'lo')]:
        sys.exit('Inspector test requires a private network namespace')
    sp.run(['ip', 'link', 'set', 'lo', 'up'], check=True)
    smoke('dev', sys.argv[1], 'Inspect ready', inspect, options=('--inspect',))
