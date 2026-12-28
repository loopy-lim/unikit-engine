import ctypes as c
import http.client
import os
import re
import shutil
import subprocess as sp
import tempfile
import time
from pathlib import Path
from access import access_session
from metro_notice import MESSAGE, TITLE, notice_frame
from smoke import ROOT, focus_window, smoke


def interact(out, lib, conn, env, app):
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi, GLib

    log = out/'host.log'
    desktop = Atspi.get_desktop(0)
    context = GLib.MainContext.default()

    def wait(label, expected):
        deadline = time.monotonic() + 18
        while app.poll() is None and time.monotonic() < deadline:
            if 'Metro HMR ready pid=' in log.read_text(errors='replace'):
                image = out/f'{label}.png'
                sp.run(['import', '-window', 'root', image], check=True, env=env, timeout=5)
                if expected == TITLE:
                    rgb = sp.check_output(['magick', image, '-depth', '8', 'rgb:-'], timeout=5)
                    if notice_frame(rgb, 800, 0, 0, 800, 600):
                        return
                else:
                    text = sp.check_output(['tesseract', image, 'stdout', '--psm', '11'], text=True, stderr=sp.DEVNULL, timeout=5)
                    if expected in text and TITLE not in text:
                        print(label, text.strip(), flush=True)
                        return
            time.sleep(.15)
        raise RuntimeError(f'Missing {expected}: {log}')

    def same_pixels(*labels):
        frames = {sp.check_output(['magick', out/f'{label}.png', '-depth', '8', 'rgb:-'], timeout=5) for label in labels}
        if len(frames) != 1:
            raise RuntimeError(f'Mismatched frames {labels}: {out}')

    def press(*keys):
        for down in (1, 0):
            for key in keys if down else reversed(keys):
                code = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(key.encode()))
                xt.XTestFakeKeyEvent(conn, code, down, 0)
                lib.XSync(conn, 0)

    def notice(label):
        wait(label, TITLE)
        deadline = time.monotonic() + 5
        while app.poll() is None and time.monotonic() < deadline:
            while context.pending():
                context.iteration(False)
            try:
                nodes = [desktop]
                for node in nodes:
                    node.clear_cache()
                    nodes.extend(filter(None, (node.get_child_at_index(i) for i in range(node.get_child_count()))))
                dialogs = [n for n in nodes if n.get_name() == TITLE]
                if dialogs:
                    dialog, = dialogs
                    button, = [n for n in nodes if n.get_role() == Atspi.Role.PUSH_BUTTON]
                    if (dialog.get_role() != Atspi.Role.DIALOG or dialog.get_description() != MESSAGE
                            or button.get_name() != 'Dismiss' or not button.get_state_set().contains(Atspi.StateType.FOCUSED)
                            or any(re.search('notice(Source|Asset)Token7', value or '') for n in nodes
                                   for value in (n.get_name(), n.get_description()))):
                        raise RuntimeError('Unexpected Metro accessibility contents')
                    return button
            except GLib.Error:
                pass
            time.sleep(.05)
        raise RuntimeError(f'No accessible Metro notice: {log}')

    wait('initial', 'Coffee 20')
    port = int(re.search(r'Metro: http://127.0.0.1:(\d+)', log.read_text()).group(1))
    request = http.client.HTTPConnection('127.0.0.1', port, timeout=3)
    request.request('GET', '/index.js.bundle?platform=ios&dev=true')
    if request.getresponse().status != 403:
        raise RuntimeError('Unauthenticated Metro request was not rejected')
    request.close()
    xt = c.CDLL('libXtst.so.6')
    xt.XTestFakeMotionEvent(conn, -1, 400, 300, 0)
    for down in (1, 0):
        xt.XTestFakeButtonEvent(conn, 1, down, 0)
        lib.XSync(conn, 0)
        time.sleep(.1)
    wait('clicked', 'Coffee 21')
    source = project/'App.js'
    source.write_text(source.read_text().replace('Coffee', 'Dinner'))
    wait('refreshed', 'Dinner 21')
    valid = source.read_text()
    focus_window(lib, conn)

    def break_update(i):
        marker = 'Metro error:'
        previous = log.read_text(errors='replace').count(marker)
        source.write_text(valid + f'\nexport const noticeSourceToken7_{i} = ;')
        deadline = time.monotonic() + 12
        while log.read_text(errors='replace').count(marker) == previous:
            if app.poll() is not None or time.monotonic() >= deadline:
                raise RuntimeError(f'Missing Metro syntax diagnostic: {log}')
            time.sleep(.05)

    break_update(1)
    notice('failed')
    press('F1')
    press('Control_L', 'r')
    break_update(2)
    notice('repeated')
    press('Escape')
    wait('dismissed', 'Dinner 21')
    press('Control_L', 'r')
    if not notice('blocked-reload').do_action(0):
        raise RuntimeError('Metro notice dismissal rejected')
    wait('accessible-dismissed', 'Dinner 21')
    press('F2')
    wait('queued', 'Queued 1')
    break_update(3)
    for number in range(1, 9):
        wait(f'queued-{number}', f'Queued {number}')
        press('Return')
    notice('before-recovery')
    if re.findall(r'^Dialog answered (\d+)$', log.read_text(errors='replace'), re.M) != list('12345678'):
        raise RuntimeError('Metro notice interrupted the application dialogs')
    print('Metro notice: eight application dialogs answered in order before the notice OK', flush=True)
    source.write_text(valid.replace('Dinner', 'Lunch'))
    wait('recovered', 'Lunch 21')
    print('Metro notice: repeated errors, Escape, guarded reload, accessible dismissal and in-place recovery OK', flush=True)
    trace = log.read_text(errors='replace')
    if len(re.findall('Metro HMR ready pid=', trace)) != 1 or trace.count('React Fast Refresh applied') < 2:
        raise RuntimeError(f'Expected stateful refresh: {log}')
    invalid = project/'assets/fonts/noticeAssetToken7.ttf'
    invalid.mkdir(parents=True)
    source.write_text(valid.replace('Dinner', 'Brunch'))
    notice('asset-error')
    trace = log.read_text(errors='replace')
    if 'Metro error: asset graph 500' not in trace or 'noticeAssetToken7' in trace:
        raise RuntimeError(f'Expected a safe asset diagnostic: {log}')
    press('Escape')
    wait('asset-held', 'Lunch 21')
    invalid.rmdir()
    source.write_text(valid)
    wait('asset-fixed', 'Dinner 21')
    source.write_text(valid.replace('Dinner', 'Lunch'))
    wait('asset-restored', 'Lunch 21')
    same_pixels('refreshed', 'dismissed', 'accessible-dismissed', 'asset-fixed')
    same_pixels('failed', 'repeated', 'blocked-reload', 'before-recovery', 'asset-error')
    same_pixels('recovered', 'asset-held', 'asset-restored')
    if log.read_text(errors='replace').count('Metro HMR ready pid=') != 1:
        raise RuntimeError(f'Unexpected host replacement after asset recovery: {log}')
    print('Metro notice: asset graph failure holds previous UI until repair OK', flush=True)
    focus_window(lib, conn)
    press('F1')
    wait('menu', 'Lunch 31')
    sp.run(['magick', '-size', '50x50', 'xc:blue', project/'square.png'], check=True)
    wait('asset', 'Lunch 20')
    trace = log.read_text(errors='replace')
    if len(set(re.findall(r'Metro HMR ready pid=(\d+)', trace))) != 2 or 'Metro assets changed; reloading' not in trace:
        raise RuntimeError(f'Expected image reload in a new host: {log}')
    for label, expected in [('menu', '255,0,0'), ('asset', '0,0,255')]:
        pixel = sp.check_output(['magick', out/f'{label}.png', '-format', '%[pixel:p{400,275}]', 'info:'], text=True)
        if expected not in pixel:
            raise RuntimeError(f'{label}: unexpected image pixel: {pixel}')
    focus_window(lib, conn)
    for down in (1, 0):
        xt.XTestFakeButtonEvent(conn, 1, down, 0)
        lib.XSync(conn, 0)
    wait('before-shortcut', 'Lunch 21')
    press('Control_L', 'r')
    wait('manual-reload', 'Lunch 20')
    trace = log.read_text(errors='replace')
    if len(set(re.findall(r'Metro HMR ready pid=(\d+)', trace))) != 3 or trace.count('RN host status=0') != 2:
        raise RuntimeError(f'Expected Ctrl+R to replace a cleanly stopped host: {log}')
    if list((Path(os.environ['XDG_CACHE_HOME'])/'unikit-desktop').rglob('*.aot')):
        raise RuntimeError('Unexpected AOT output')


with access_session(__file__), tempfile.TemporaryDirectory(prefix='unikit-refresh-') as work:
    project = Path(work)/'app'
    project.mkdir()
    os.environ['XDG_CACHE_HOME'] = str(Path(work)/'cache')
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    sp.run(['bun', 'install', '--frozen-lockfile', '--ignore-scripts'], cwd=project, check=True)
    (project/'app.json').write_text('{"name":"RefreshTest"}')
    (project/'worklet.js').write_text("export function probe() { 'worklet'; return 42; }")
    plain = "module.exports = {presets:['module:@react-native/babel-preset']};"
    for plugin in ('off', 'on', 'off'):
        config = (ROOT/'test/reanimated/babel.config.js').read_text() if plugin == 'on' else plain
        (project/'babel.config.js').write_text(config)
        sp.run(['node', ROOT/'test/metro-cache.mjs', project, plugin], check=True, timeout=90, stdout=sp.DEVNULL)
    print('Metro shared transform cache: Worklets off, on, off OK', flush=True)
    (project/'index.js').write_text("import {AppRegistry} from 'react-native'; import App from './App'; if ('__unikitMetroNotice' in globalThis) throw Error('Metro host binding exposed'); AppRegistry.registerComponent('RefreshTest', () => App);")
    sp.run(['magick', '-size', '50x50', 'xc:red', project/'square.png'], check=True)
    (project/'App.js').write_text('''import React, {useState} from 'react';
import {Alert, DevSettings, Image, Pressable, Text} from 'react-native';
export default function App() {
  const [count, setCount] = useState(20);
  React.useEffect(() => {
    DevSettings.addMenuItem('Add ten', () => setCount(x => x + 10));
    DevSettings.addMenuItem('Queue alerts', () => {
      for (let i = 1; i <= 8; i++) {
        Alert.alert(`Queued ${i}`, '', [{text: 'Done', onPress: () => console.log(`Dialog answered ${i}`)}]);
      }
    });
  }, []);
  return <Pressable style={{flex: 1, alignItems: 'center', justifyContent: 'center'}} onPress={() => setCount(count + 1)}>
    <Image source={require('./square.png')} style={{width: 50, height: 50}} />
    <Text style={{fontSize: 38}}>Coffee {count}</Text>
  </Pressable>;
}
''')
    smoke('dev', str(project), 'Coffee 20', interact)
