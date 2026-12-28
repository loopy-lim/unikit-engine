import ctypes as c
import functools
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import subprocess as sp
import tempfile
import time
from unittest.mock import patch
from smoke import ROOT, smoke

LOADER = Path('/usr/lib/libvulkan.so.1')


def faults(state, library):
    if 'UNIKIT_TEST_VULKAN_FAULTS' not in os.environ:
        return []
    if os.environ['UNIKIT_TEST_VULKAN_FAULTS'] != '1' or library is None or library.name != 'libvulkan_lvp.so':
        raise RuntimeError('Vulkan faults need UNIKIT_TEST_VULKAN_FAULTS=1 and a single Lavapipe UNIKIT_TEST_VULKAN_ICD')
    if any(Path('/dev', name).exists() for name in ('dri', 'input')):
        raise RuntimeError('Vulkan faults need an environment without /dev/dri or /dev/input')
    inherited = [key for key in ('DISPLAY', 'WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'SWAYSOCK', 'DBUS_SESSION_BUS_ADDRESS',
                                 'AT_SPI_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'LD_LIBRARY_PATH', 'LD_PRELOAD') if key in os.environ]
    home = Path(os.environ.get('HOME', ''))
    if (inherited or not home.is_absolute() or home.resolve() == Path(pwd.getpwuid(os.getuid()).pw_dir).resolve()
            or home.resolve().parent != state.parent.resolve() or not home.is_dir() or home.stat().st_mode & 0o077
            or any(home.resolve() not in Path(os.environ.get(key, '')).resolve().parents
                   for key in ('XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME'))):
        raise RuntimeError('Vulkan faults require a private session and temporary HOME with isolated XDG paths')
    if not LOADER.is_file() or not shutil.which('clang'):
        raise RuntimeError(f'Vulkan faults need clang and {LOADER}')
    (state/'lib').mkdir()
    sp.run(['clang', '-shared', '-fPIC', '-Wall', '-Wextra', '-Werror', '-o', str(state/'lib/libvulkan.so.1'),
            str(ROOT/'test/renderer/fault.c')], check=True)
    return ['wait', 'submit', 'map']


def exercise(out, lib, conn, env, app, fault=None):
    xt = c.CDLL('libXtst.so.6')
    log = out/'host.log'
    samples = []

    def capture(step, width=800, height=600):
        path = out/f'render-{step}.png'
        sp.run(['import', '-window', 'root', path], env=env, check=True, timeout=5)
        data = sp.check_output(['magick', path, '-crop', f'{width}x{height}+0+0', '-depth', '8', 'rgb:-'], timeout=5)
        if len(data) != width*height*3:
            raise RuntimeError('Missing frame pixels')
        return data

    def click():
        xt.XTestFakeMotionEvent(conn, -1, 62, 88, 0)
        for down in (1, 0):
            xt.XTestFakeButtonEvent(conn, 1, down, 0)
        lib.XSync(conn, 0)

    for i in range(5):
        if fault and i == 2:
            trace = log.read_text(errors='replace')
            used = re.findall(r'^paint=(\w+)', trace, re.M)
            if not used or set(used) != {'vulkan'} or 'using CPU' in trace:
                raise RuntimeError(f'Vulkan was not exclusive before {fault.stem} fault: {out}')
            fault.touch(exist_ok=False)
        if i:
            click()
        end = time.monotonic()+4
        while app.poll() is None and time.monotonic() < end:
            time.sleep(.08)
            image = capture(i)
            if not samples or image != samples[-1]:
                break
        else:
            raise RuntimeError(f'Unchanged frame {i}: {out}')
        samples.append(image)
    if not fault and (samples[0] != samples[4] or len(set(samples)) != 4):
        raise RuntimeError(f'Wrong restoration: {out}')
    for step, x, color in [(0, 120, 'fd8422'), (1, 120, 'cfe6ee'), (2, 240, '764190'), (3, 480, 'fd8422'), (3, 520, 'f6f7fa')]:
        start = (240*800+x)*3
        if samples[step][start:start+3].hex() != color:
            raise RuntimeError(f'Wrong color step={step} x={x}: {out}')
    def pixel(step, x, y=412):
        start = (y*800+x)*3
        return tuple(samples[step][start:start+3])
    for step, x, expected in [(0, 94, (0, 255, 255)), (1, 94, (255, 0, 255)), (2, 94, (255, 0, 0)),
                              (0, 164, (54, 54, 54)), (0, 234, (251, 124, 125)),
                              (0, 395, (0, 0, 255)), (0, 444, (128, 255, 255)),
                              (0, 514, (0, 91, 0)), (0, 581, (0, 0, 255)), (2, 581, (246, 247, 250))]:
        actual = pixel(step, x)
        if any(abs(a-b) > 2 for a, b in zip(actual, expected)):
            raise RuntimeError(f'Filter step={step} x={x}: {actual} instead of {expected} in {out}')
    for step, x, expected in [(0, 536, (255, 0, 0)), (0, 580, (0, 0, 255)), (0, 594, (81, 34, 171)),
                              (2, 536, (255, 238, 0)), (2, 594, (246, 247, 250))]:
        if pixel(step, x, 208) != expected:
            raise RuntimeError(f'Gradient or box shadow {step=} {x=}: {pixel(step, x, 208)} in {out}')
    for y, color in [(333, (0, 0, 255)), (341, (255, 0, 0)), (349, (0, 0, 255)), (357, (255, 0, 0))]:
        if pixel(0, 365, y) != color or pixel(2, 365, y) != (207, 230, 238):
            raise RuntimeError(f'Repeating gradient or removal incorrect at {y}: {out}')
    if pixel(0, 260, 350)[0] >= 120 or pixel(2, 260, 350) != (207, 230, 238):
        raise RuntimeError(f'Transformed shadow or restoration incorrect: {out}')
    if pixel(0, 596, 270)[0] > 55 or pixel(2, 596, 270) != (246, 247, 250):
        raise RuntimeError(f'Legacy shadow or restoration incorrect: {out}')
    if not 80 < pixel(0, 288)[1] < 155 or pixel(0, 279) != (246, 247, 250):
        raise RuntimeError(f'Blur or clip incorrect: {out}')
    lib.XDefaultRootWindow.restype = c.c_ulong
    root, child = c.c_ulong(lib.XDefaultRootWindow(conn)), c.c_ulong()
    coords = [c.c_int() for _ in range(5)]
    if not lib.XQueryPointer(conn, root, c.byref(root), c.byref(child), *(c.byref(i) for i in coords)) or not child.value:
        raise RuntimeError('No renderer window')
    for w, h in [(620, 440), (800, 600)]:
        mark = log.stat().st_size
        lib.XResizeWindow(conn, child, w, h)
        lib.XSync(conn, 0)
        end = time.monotonic()+5
        while app.poll() is None and time.monotonic() < end:
            if f'presented {w}x{h}' in log.read_bytes()[mark:].decode(errors='replace'):
                break
            time.sleep(.05)
        else:
            raise RuntimeError(f'No resize presentation: {out}')
        samples.append(capture(w, w, h))
    start = (349*620+365)*3
    if samples[-2][start:start+3].hex() != 'aaee22':
        raise RuntimeError(f'Percentage gradient tile did not resize: {out}')
    if samples[-1] != samples[4 if fault else 0]:
        raise RuntimeError(f'Wrong resize restoration: {out}')
    trace = log.read_text(errors='replace')
    frames = re.findall(r'^paint=(\w+) region=(\d+),(\d+),(\d+),(\d+) copy=(\d+)x(\d+)$', trace, re.M)
    if not frames or not fault and any(frame[0] != backend for frame in frames):
        raise RuntimeError(f'Unexpected renderer: {out}')
    if backend == 'vulkan' and not re.search(r'Vulkan: (llvmpipe|SwiftShader)', trace):
        raise RuntimeError('Expected a software Vulkan driver')
    if fallback and 'Vulkan unavailable:' not in trace:
        raise RuntimeError('Missing explicit CPU fallback')
    small = [f for f in frames if int(f[3]) < 600 and int(f[4]) < 320 and f[3:5] == f[5:]]
    if bool(small) != partial:
        raise RuntimeError(f'Unexpected damage: {out}')
    if fault:
        if samples != references['vulkan'][:2] + references['cpu'][2:]:
            raise RuntimeError(f'Wrong {fault.stem} fault frames: {out}')
        before, marker, after = trace.partition(f'RENDER_FAILURE {fault.stem}\n')
        order = [after.find(key) for key in ('Vulkan failed: ', 'paint=cpu ', 'presented ')]
        if (not marker or trace.count('RENDER_FAILURE ') != 1 or trace.count('Vulkan failed: ') != 1
                or trace.count('; using CPU') != 1 or 'Vulkan unavailable:' in trace or min(order) < 0 or order != sorted(order)
                or re.search(r'^paint=cpu', before, re.M) or re.search(r'^paint=vulkan', after, re.M)):
            raise RuntimeError(f'Wrong {fault.stem} fault trace: {out}')
        cpu = [f for f in frames if f[0] == 'cpu']
        whole, shrink = ('cpu', '0', '0', '800', '600', '800', '600'), ('cpu', '0', '0', '620', '440', '620', '440')
        if len(cpu) < 5 or cpu[0] != whole or cpu[-2:] != [shrink, whole] or any(f not in small for f in cpu[1:-2]):
            raise RuntimeError(f'Wrong {fault.stem} fault damage: {out}')
        print(f'vulkan {fault.stem} fault mid-frame CPU fallback: full Vulkan then full CPU frames, full then partial damage, resize and restoration OK')
        return
    if partial:
        if references[backend] != samples:
            raise RuntimeError(f'Partial versus full pixels differ: {out}')
    else:
        references[backend] = samples
    print(f'{backend} partial={partial} fallback={fallback} transform, opacity, filters, gradients, shadows, removal, resize and restoration OK')


with tempfile.TemporaryDirectory(prefix='unikit-renderer-') as tmp, tempfile.TemporaryDirectory(prefix='unikit-vulkan-fault-') as state:
    project = Path(tmp)
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'runtime/js'/name, project/name)
    shutil.copyfile(ROOT/'test/renderer/index.js', project/'index.js')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'app.json').write_text('{"name":"Renderer"}')
    references = {}
    for key in ('VK_INSTANCE_LAYERS', 'VK_ADD_DRIVER_FILES', 'VK_LOADER_DRIVERS_SELECT', 'VK_LOADER_DRIVERS_DISABLE'):
        os.environ.pop(key, None)
    os.environ['VK_LOADER_LAYERS_DISABLE'] = '~implicit~'
    drivers = os.environ.get('UNIKIT_TEST_VULKAN_ICD')
    cases = [('dev', 'cpu', False, False), ('dev', 'cpu', True, False), ('dev', 'cpu', True, True)]
    if drivers:
        driver = Path(drivers).resolve(strict=True)
        library = Path(json.loads(driver.read_text())['ICD']['library_path'])
        if library.name not in ('libvulkan_lvp.so', 'libvk_swiftshader.so') or ':' in str(driver):
            raise RuntimeError('Only a single software ICD is allowed')
        cases += [('dev', 'vulkan', False, False), ('dev', 'vulkan', True, False), ('aot', 'cpu', True, True)]
    kinds = faults(Path(state), library if drivers else None)
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    for mode, backend, partial, fallback in cases:
        icd = str(driver) if drivers and (mode == 'aot' or backend == 'vulkan') else str(project/'absent.json')
        os.environ.update(VK_DRIVER_FILES=icd, VK_ICD_FILENAMES=icd, UNIKIT_DESKTOP_RENDERER='vulkan' if fallback else backend,
                          UNIKIT_DESKTOP_DAMAGE='partial' if partial else 'full')
        smoke(mode, str(project), 'Renderer', exercise)
    for kind in kinds:
        backend, partial, fallback = 'vulkan', True, False
        fault = Path(state)/f'{kind}.armed'
        with patch.dict(os.environ, VK_DRIVER_FILES=str(driver), VK_ICD_FILENAMES=str(driver),
                        UNIKIT_DESKTOP_RENDERER='vulkan', UNIKIT_DESKTOP_DAMAGE='partial',
                        LD_LIBRARY_PATH=str(Path(state)/'lib'), UNIKIT_TEST_VULKAN_FAULT=kind, UNIKIT_TEST_VULKAN_ARMED=str(fault)):
            smoke('dev', str(project), 'Renderer', functools.partial(exercise, fault=fault))
