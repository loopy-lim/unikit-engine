import json
import shlex
import subprocess
import sys
from pathlib import Path

cache = Path(sys.argv[1]).resolve()
desktop = Path(sys.argv[2]).resolve()
out = desktop / 'runtime'
build = cache / 'bun-bun-v1.5.0/build/release'
hermes = cache / 'build'
runtime = Path(json.loads((desktop / 'bun/unit.json').read_text())['output'])
if runtime.resolve().parent != desktop / 'bun':
    raise ValueError('Expected a local Bun runtime')
inputs = shlex.split((build / 'bun-profile.rsp').read_text())
lazy = shlex.split((build / 'bun-profile.lazy.rsp').read_text())
if lazy[:1] != ['--start-lib'] or lazy[-1:] != ['--end-lib'] or sum(Path(i).name == runtime.name for i in inputs) != 1:
    raise ValueError('Unexpected Bun link inputs')
files = [runtime if Path(i).name == runtime.name else (build / i).resolve() for i in inputs + lazy[1:-1]]
cmake = desktop / 'cmake'
files += [cmake / rel for rel in ['engine/libnative_runtime.a', 'CMakeFiles/desktop_glue.dir/engine/bridge.cpp.o',
                                 'libfabric.a', 'libmodules.a', 'libpresentation.a']]
files.append(cache / 'native/glog/lib/libglog.a')
files += [hermes / 'lib/libhermesvm_a.a', hermes / 'jsi/libjsi.a',
          hermes / 'external/boost/boost_1_86_0/libs/context/libboost_context.a']
commands = ['create libfabric_bridge.tmp']
for path in files:
    if not path.is_file() or any(ch.isspace() for ch in str(path)):
        raise ValueError(path)
    commands.append(('addmod ' if path.suffix == '.o' else 'addlib ') + str(path))
subprocess.run(['llvm-ar', '-M'], input='\n'.join(commands + ['save', 'end', '']), cwd=out, text=True, check=True)
(out / 'libfabric_bridge.tmp').replace(out / 'libfabric_bridge.a')
args = shlex.split((out / 'link.command').read_text())
if args[1:3] != ['@bun-profile.rsp', '-Wl,@bun-profile.lazy.rsp'] or args[-2:] != ['-o', 'bun-profile']:
    raise ValueError('Unexpected Bun linker command')
flags = [arg for arg in args[3:-2] if not arg.startswith('-Wl,-Map=') and arg not in ('-Wl,--no-eh-frame-hdr', '-static-libgcc')]
flags.append('-Wl,--eh-frame-hdr')
flags += ['-Wl,--thinlto-jobs=10', f'-Wl,--thinlto-cache-dir={out}/lto', f'-Wl,-Map={out}/host.map',
          '-licui18n', '-licuuc', '-lm', '-l:libstdc++.a', '-lgcc_s', '-lgcc', '-lc']
flags += ['-ldouble-conversion', '-lfmt', '-lwayland-client', '-ldrm', '-lsqlite3', '-lgio-2.0', '-lgobject-2.0', '-lglib-2.0']
(out / 'flags').write_text('\n'.join(flags) + '\n')
