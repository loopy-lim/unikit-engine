import os
from pathlib import Path
import shlex
import subprocess as sp
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from smoke import ROOT, virtual_display

build = ROOT/'.build/clay-rn'
rust = ROOT/'runtime/rust'
target = rust/'target/debug'
sdk = target/'clay-sdk'
if not (build/'build.ninja').is_file():
    sys.exit('Run npm run clay:hermes first')

for args in [['-p', 'unikit-fabric-desktop'], ['-p', 'unikit-fabric', '--example', 'mount']]:
    sp.run(['cargo', 'build', '--manifest-path', rust/'Cargo.toml', '--locked', *args], check=True)
commands = sp.check_output(['ninja', '-C', build, '-t', 'commands'], text=True)
flags = shlex.split(next(line for line in commands.splitlines() if line.endswith('/clay-tree.cpp') and ' -c ' in line))
flags = flags[:flags.index('-MD')]
with tempfile.TemporaryDirectory(dir=build) as work:
    out = Path(work)
    fixture = out/'desktop-mount'
    sp.run([*flags, '-I', ROOT/'runtime/fabric/desktop', ROOT/'test/clay/desktop-mount.cpp',
            '-o', fixture, '-Wl,--gc-sections', '-Wl,--start-group', target/'libunikit_fabric_desktop.a',
            'libfabric.a', 'libmodules.a', 'engine/libnative_runtime.a', '../engines/build/lib/libhermesvm_a.a',
            '../engines/build/jsi/libjsi.a', '../engines/native/glog/lib/libglog.a', '-Wl,--end-group',
            '-ldouble-conversion', '-lfmt', '-latomic', '-licui18n', '-licuuc', '-ldl', '-lpthread'], cwd=build, check=True)
    commits = sp.check_output([fixture], timeout=10)
    with virtual_display(out) as display:
        env = dict(os.environ, DISPLAY=display, UNIKIT_CLAY_LIBRARY=str(sdk/'lib/liblynx.so'),
                   UNIKIT_CLAY_ICU=str(sdk/'data/icudtl.dat'))
        env.pop('WAYLAND_DISPLAY', None)
        env.pop('WAYLAND_SOCKET', None)
        sp.run([target/'examples/mount'], env=env, input=commits, check=True, timeout=20)
        sp.run(['cargo', 'test', '--locked', '--manifest-path', rust/'Cargo.toml', '-p', 'unikit-fabric-desktop',
                'mounted_frames', '--', '--ignored'], env=env, check=True, timeout=90)
