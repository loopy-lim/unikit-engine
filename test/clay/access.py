import os
from pathlib import Path
import shutil
import subprocess as sp
import sys
import tempfile
import time


ROOT = Path(__file__).resolve().parents[2]


def exercise(root):
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi, GLib

    for name in ('package.json', 'bun.lock'):
        shutil.copy(ROOT / 'runtime/js' / name, root)
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=root, check=True, stdout=sp.DEVNULL)
    (root / 'babel.config.js').write_text("module.exports={presets:['module:@react-native/babel-preset']};")
    (root / 'index.js').write_text('''
import React from 'react';
import {AppRegistry, AccessibilityInfo, Pressable, Text, TextInput, View} from 'react-native';
function Controls() {
  const [count, setCount] = React.useState(0);
  const [motion, setMotion] = React.useState(null);
  React.useEffect(() => { AccessibilityInfo.isReduceMotionEnabled().then(setMotion); }, []);
  return <View>
    <Pressable accessibilityRole="button" accessibilityLabel="Advance" style={{width: 180, height: 64}}
      onPress={() => {setCount(n => n + 1); AccessibilityInfo.announceForAccessibility('Advanced');}}>
      <Text>Next</Text>
    </Pressable>
    <Text>{'Count ' + count}</Text>
    <Text>{'Reduce motion ' + motion}</Text>
    <View accessibilityElementsHidden><Text>Hidden subtree</Text></View>
    <TextInput secureTextEntry accessibilityLabel="Passcode" value="privateProbe" />
  </View>;
}
AppRegistry.registerComponent('Controls', () => Controls);
''')
    context = GLib.MainContext.default()
    desktop = Atspi.get_desktop(0)
    app = sp.Popen([ROOT / 'bin/unikit', 'dev'], cwd=root)

    def wait_for(expected):
        nodes = {}
        deadline = time.monotonic() + 25
        while time.monotonic() < deadline and app.poll() is None:
            while context.pending():
                context.iteration(False)
            nodes = {}
            stack = [desktop]
            try:
                while stack:
                    node = stack.pop()
                    node.clear_cache()
                    nodes[node.get_name()] = node
                    stack.extend(filter(None, (node.get_child_at_index(i) for i in range(node.get_child_count()))))
                if expected <= nodes.keys():
                    return nodes
            except GLib.Error:
                pass
            time.sleep(.05)
        raise RuntimeError(f'Expected {expected}, saw {list(nodes)}')

    try:
        nodes = wait_for({'Advance', 'Passcode', 'Count 0', 'Reduce motion false'})
        assert 'Hidden subtree' not in nodes
        assert nodes['Passcode'].get_role() == Atspi.Role.PASSWORD_TEXT
        for name, node in nodes.items():
            assert 'privateProbe' not in name
            if 'Text' in node.get_interfaces():
                assert 'privateProbe' not in node.get_text(0, -1)
        button = nodes['Advance']
        assert button.get_role() == Atspi.Role.PUSH_BUTTON
        bounds = button.get_extents(Atspi.CoordType.WINDOW)
        assert (bounds.width, bounds.height) == (180, 64)
        assert button.do_action(0)
        assert 'Count 0' not in wait_for({'Count 1'})
        print('Clay AT-SPI: role, bounds, action, RN update, reduced motion, private input and hidden descendants passed')
    finally:
        if app.poll() is None:
            app.terminate()
            assert app.wait(timeout=10) == 143


if __name__ == '__main__':
    if len(sys.argv) == 1:
        env = {key: value for key, value in os.environ.items() if key not in (
            'DBUS_SESSION_BUS_ADDRESS', 'AT_SPI_BUS_ADDRESS', 'WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'NO_AT_BRIDGE', 'UNIKIT_DESKTOP_HOST')}
        with tempfile.TemporaryDirectory() as directory:
            env.update(XDG_RUNTIME_DIR=directory, XDG_CONFIG_HOME=directory + '/config', XDG_DATA_HOME=directory,
                       XDG_CACHE_HOME=directory, GSETTINGS_BACKEND='memory', MESA_SHADER_CACHE_DISABLE='true')
            sp.run(['dbus-run-session', '--', 'xvfb-run', '-a', sys.executable, __file__, directory], env=env, check=True)
    elif os.environ.get('XDG_DATA_HOME') == sys.argv[1] and os.environ.get('GSETTINGS_BACKEND') == 'memory':
        sp.run(['gdbus', 'call', '--session', '--dest', 'org.a11y.Bus', '--object-path', '/org/a11y/bus',
                '--method', 'org.freedesktop.DBus.Properties.Set', 'org.a11y.Status', 'IsEnabled', '<true>'], check=True)
        registry = sp.Popen(['/usr/lib/at-spi2-registryd'])
        try:
            exercise(Path(sys.argv[1]))
        finally:
            registry.terminate()
            registry.wait(timeout=5)
