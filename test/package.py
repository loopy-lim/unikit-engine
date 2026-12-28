import ctypes as c
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess as sp
import sys
import tempfile
import time
from smoke import ROOT, close, focus_window, virtual_display


ID = 'dev.unikit.packed'
CLI = ROOT/'bin/unikit-desktop.mjs'
RUNTIME = ROOT/'.build/runtime'
SYSROOT = None
if len(sys.argv) == 4 and sys.argv[1] == '--arm64':
    RUNTIME, SYSROOT = (Path(arg).resolve(strict=True) for arg in sys.argv[2:])
    if os.uname().machine != 'x86_64' or not (SYSROOT/'lib/ld-linux-aarch64.so.1').is_file():
        raise SystemExit('Expected an x86_64 builder and a Linux ARM64 sysroot')
elif len(sys.argv) != 1:
    raise SystemExit('package.py [--arm64 RUNTIME_DIR SYSROOT]')


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def package(work):
    project = work/'source'
    project.mkdir()
    for name in ('package.json', 'bun.lock'):
        shutil.copyfile(ROOT/'test/storage'/name, project/name)
    shutil.copyfile(ROOT/'test/package/index.js', project/'index.js')
    (project/'app.json').write_text('{"name":"Packed"}')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    (project/'assets/fonts').mkdir(parents=True)
    shutil.copyfile('/usr/share/fonts/liberation/LiberationMono-Regular.ttf', project/'assets/fonts/PackMono.ttf')
    sp.run(['magick', '-size', '160x80', 'xc:#147350', project/'badge.png'], check=True)
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile', '--backend=copyfile'], cwd=project,
           check=True, stdout=sp.DEVNULL, timeout=90)
    assert (project/'bun.lock').read_bytes() == (ROOT/'test/storage/bun.lock').read_bytes()
    env = dict(os.environ, XDG_CACHE_HOME=str(work/'cache'), XDG_DATA_HOME=str(work/'data'))
    output = work/'Release One'
    args = [CLI, 'package', project, '--id', ID]
    if SYSROOT:
        args.extend(['--target', 'linux-arm64'])
        env.update(UNIKIT_DESKTOP_HOST=str(RUNTIME/'rn-host'), QEMU_LD_PREFIX=str(SYSROOT), QEMU_CPU='max')
    args.extend(['--output', output.name])
    source = digest(project/'index.js')
    sp.run(args, cwd=work, env=env, check=True, timeout=120)
    manifest = json.loads((output/'manifest.json').read_bytes())
    assert manifest['format'] == 1 and manifest['app'] == 'Packed' and manifest['id'] == ID
    files = {str(p.relative_to(output)): digest(p) for p in output.rglob('*') if p.is_file() and p.name != 'manifest.json'}
    assert manifest['files'] == files and len(files) == 7
    assert files['rn-host'] == digest(RUNTIME/'rn-host')
    assert files['start'] == digest(RUNTIME/'unikit-launcher')
    assert files['assets/badge.png'] == digest(project/'badge.png')
    assert files['assets/fonts/PackMono.ttf'] == digest(project/'assets/fonts/PackMono.ttf')
    lib, = [name for name in files if re.fullmatch(r'host-lib/libstd-[0-9a-f]{16}\.so', name)]
    assert files[lib] == digest(RUNTIME/lib)
    if SYSROOT:
        for name in ('rn-host', 'start', lib):
            with (output/name).open('rb') as binary:
                assert binary.read(20)[18:] == b'\xb7\x00'
        with (output/'app.aot').open('rb') as aot:
            aot.seek(-128, 2)
            assert b'(Linux arm64)' in aot.read()
    assert output.stat().st_mode & 0o777 == 0o700
    print('Package hashes:', *(files[name] for name in ['rn-host', 'start', lib, 'app.bundle.js', 'app.aot']), flush=True)
    assert not (work/'cache/unikit-desktop').exists() and not (work/'data').exists()
    assert digest(project/'index.js') == source
    result = sp.run(args, cwd=work, env=env, capture_output=True, timeout=10)
    assert result.returncode == 1 and b'Package destination already exists' in result.stderr
    existing = work/'Empty'
    existing.mkdir()
    (work/'Redirect').symlink_to(existing)
    for dest in ('Empty', 'Redirect'):
        result = sp.run([*args[:-1], dest], cwd=work, env=env, capture_output=True, timeout=10)
        assert result.returncode == 1 and b'Package destination already exists' in result.stderr
    assert not list(existing.iterdir()) and (work/'Redirect').is_symlink()
    copy = work/'runtime'
    (copy/'host-lib').mkdir(parents=True)
    for name in ('rn-host', 'runtime.sha256', 'unikit-launcher', lib):
        shutil.copy2(RUNTIME/name, copy/name)
    altered = dict(env, UNIKIT_DESKTOP_HOST=str(copy/'rn-host'), LD_LIBRARY_PATH=str(RUNTIME/'host-lib'))
    for name in ('unikit-launcher', lib):
        (copy/name).write_bytes(b'truncated')
        result = sp.run([*args[:-1], 'Damaged'], cwd=work, env=altered, capture_output=True, timeout=90)
        assert result.returncode != 0 and not (work/'Damaged').exists()
        assert not list(work.glob('.unikit-package-*'))
        assert b'Runtime files changed' in result.stderr and b'Writing bundle' not in result.stdout
        shutil.copy2(RUNTIME/name, copy/name)
    print('Package: damaged launcher and library rejected before compilation even with LD_LIBRARY_PATH override OK', flush=True)
    with (copy/'rn-host').open('rb') as f:
        machine = int.from_bytes(f.read(20)[18:], 'little')
    assert machine in (62, 183)
    foreign = (183 if machine == 62 else 62).to_bytes(2, 'little')
    for name, offset, value in [('unikit-launcher', 18, foreign), (lib, 18, foreign),
                                ('unikit-launcher', 16, b'\x01\x00'), (lib, 16, b'\x02\x00'),
                                ('unikit-launcher', 24, bytes(8)), (lib, 24, (1).to_bytes(8, 'little'))]:
        with (copy/name).open('r+b') as f:
            f.seek(offset)
            f.write(value)
        (copy/'runtime.sha256').write_text(''.join(f'{digest(copy/n)}  {n}\n' for n in ('rn-host', 'unikit-launcher', lib)))
        result = sp.run([*args[:-1], 'Mixed'], cwd=work, env=altered, capture_output=True, timeout=15)
        assert result.returncode == 1 and b'Expected a Linux' in result.stderr
        assert not (work/'Mixed').exists() and not list(work.glob('.unikit-package-*'))
        shutil.copy2(RUNTIME/name, copy/name)
    print('Package: wrong ELF architecture, type and entry point rejected with matching checksums OK', flush=True)
    race = work/'Race'
    with tempfile.TemporaryFile(dir=work) as sink:
        other = sp.Popen([*args[:-1], race.name], cwd=work, env=env, stdout=sink, stderr=sp.STDOUT)
        try:
            end = time.monotonic()+10
            while not list(work.glob('.unikit-package-*/rn-host')):
                assert other.poll() is None and time.monotonic() < end
                time.sleep(.01)
            race.mkdir()
            before = race.stat()
            assert other.wait(timeout=90) == 1
        finally:
            if other.poll() is None:
                other.kill()
                other.wait()
        sink.seek(0)
        assert b'Command failed: /usr/bin/mv' in sink.read()
    assert race.stat().st_ino == before.st_ino and not list(race.iterdir())
    (project/'index.js').write_text('export const deliberatelyBroken = ;')
    result = sp.run([*args[:-1], 'Failed'], cwd=work, env=env, capture_output=True, timeout=60)
    assert result.returncode == 1 and b'deliberatelyBroken' in result.stderr and not (work/'Failed').exists()
    assert manifest == json.loads((output/'manifest.json').read_bytes())
    assert not list(work.glob('.unikit-package-*'))
    assert not (work/'cache/unikit-desktop').exists() and not (work/'data').exists()
    shutil.rmtree(project)
    print('Package: concurrent destination preserved and failed builds cleaned OK', flush=True)
    print('Package: fresh AOT, host, assets, no cache pointer and no overwrite OK', flush=True)
    return output, manifest


def signed_install(work, folder):
    archive = work/'Release One.tar.zst'
    key = work/'test-key'
    signers = work/'allowed_signers'
    dest = work/'Installed app'
    sp.run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', key], check=True)
    public = key.with_suffix('.pub').read_text()
    signers.write_text('publisher '+public)
    args = [ROOT/'bin/install-linux.sh', archive, signers, dest]

    def reject(reason=b''):
        result = sp.run(args, capture_output=True, timeout=30)
        assert result.returncode != 0 and reason in result.stderr
        assert not dest.exists() and not list(work.glob('.unikit-install-*'))

    sign = ['ssh-keygen', '-Y', 'sign', '-f', key, '-n', 'unikit-desktop', archive]
    (folder/'assets').chmod(0o555)
    try:
        sp.run(['bsdtar', '--exclude', 'host-lib', '-cf', archive, '-C', folder, '.'], check=True)
        sp.run(sign, check=True)
        reject(b'Expected one bundled Rust standard library')
    finally:
        (folder/'assets').chmod(0o700)
    Path(str(archive)+'.sig').unlink()
    sp.run(['bsdtar', '--zstd', '-cf', archive, '-C', folder, '.'], check=True)
    reject(b'Expected an archive')
    sp.run(sign, check=True)
    key.unlink()
    signers.write_text('other '+public)
    reject()
    signers.write_text('publisher '+public)
    with archive.open('ab') as f:
        size = f.tell()
        f.write(b'changed')
    reject()
    with archive.open('r+b') as f:
        f.truncate(size)
    dest.symlink_to(work/'absent')
    reject()
    assert dest.is_symlink()
    dest.unlink()
    sp.run(args, check=True, timeout=30)
    assert dest.stat().st_mode & 0o777 == 0o700 and not list(work.glob('.unikit-install-*'))
    assert (dest/'manifest.json').read_bytes() == (folder/'manifest.json').read_bytes()
    assert sp.run(args, capture_output=True, timeout=10).returncode == 1
    shutil.rmtree(folder)
    print('Package: signed install, wrong signer, changed archive and overwrite refusal OK', flush=True)
    return dest


def sandbox(work, folder, dest, display):
    args = ['bwrap', '--unshare-all', '--die-with-parent', '--new-session', '--clearenv',
            '--proc', '/proc', '--dev', '/dev',
            '--tmpfs', '/tmp', '--tmpfs', '/run', '--dir', '/tmp/home', '--chdir', '/tmp',
            '--ro-bind', folder, dest, '--bind', work/'data', '/data']
    if SYSROOT:
        args.extend(['--ro-bind', SYSROOT/'lib', '/lib', '--setenv', 'QEMU_CPU', 'max'])
        if (SYSROOT/'usr/lib').is_dir():
            args.extend(['--ro-bind', SYSROOT/'usr/lib', '/usr/lib'])
    else:
        args.extend(['--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib', '/lib64',
                     '--ro-bind', '/usr/lib', '/usr/lib', '--ro-bind', '/etc/ld.so.cache', '/etc/ld.so.cache'])
    for path in ('/usr/share/fonts', '/usr/share/X11', '/usr/share/glib-2.0/schemas', '/etc/fonts'):
        args.extend(['--ro-bind', path, path])
    xkb = Path('/usr/share/X11/xkb')
    if xkb.is_symlink():
        directory = xkb.resolve(strict=True)
        args.extend(['--ro-bind', directory, directory])
    if display:
        socket = '/tmp/.X11-unix/X'+display[1:]
        args.extend(['--ro-bind', socket, socket, '--setenv', 'DISPLAY', display])
    for key, value in {
        'HOME': '/tmp/home', 'XDG_DATA_HOME': '/data', 'LANG': 'C.UTF-8', 'GSETTINGS_BACKEND': 'memory',
        'VK_DRIVER_FILES': '/dev/null', 'VK_ICD_FILENAMES': '/dev/null', 'VK_LOADER_LAYERS_DISABLE': '~implicit~',
        'LIBGL_ALWAYS_SOFTWARE': '1', 'GALLIUM_DRIVER': 'llvmpipe', 'FB_APP': 'Wrong', 'FB_STORAGE_PATH': '/bad',
        'FB_ALLOW_NOTIFICATIONS': '1', 'FB_INITIAL_URL': 'example://wrong', 'FB_METRO_ENTRY': '/missing',
        'FB_LINK_SCHEME': 'invalid!', 'BUN_JSC_useAOT': '0', 'UNIKIT_DESKTOP_TRACE_FIXTURE': '1',
        'UNIKIT_DESKTOP_XHR_LOOPBACK_PORT': '17401', 'UNIKIT_DESKTOP_WS_LOOPBACK_PORT': '17402',
        'UNIKIT_DESKTOP_IMAGE_LOOPBACK_PORT': '17403', 'FB_FONT': '/missing', 'NODE_OPTIONS': '--invalid',
        'LD_LIBRARY_PATH': '/missing',
    }.items():
        args.extend(['--setenv', key, value])
    return [*args, '--remount-ro', '/']


def controls(work, folder, manifest):
    prefix = sandbox(work, folder, '/packed', None)
    def reject(extra=(), argv=(), reason='Invalid or incomplete package'):
        result = sp.run([*prefix, *extra, '--', '/packed/start', *argv], capture_output=True, timeout=6)
        assert result.returncode == 1 and result.stderr == f'unikit-desktop: {reason}\n'.encode() and not result.stdout, (reason, result.returncode, result.stderr[:180])
    reject(argv=['--allow-notifications'], reason='The packaged app takes no arguments')
    wrong = work/'damaged'
    wrong.write_bytes(b'bad')
    for file in ['rn-host', 'app.aot', 'app.bundle.js', 'assets/badge.png', 'assets/fonts/PackMono.ttf', 'manifest.json']:
        reject(['--ro-bind', wrong, '/packed/'+file])
    lib, = [key for key in manifest['files'] if key.startswith('host-lib/')]
    reject(['--ro-bind', wrong, '/packed/'+lib])
    reject(['--tmpfs', '/packed/host-lib'])
    reject(['--tmpfs', '/usr/share/fonts'], reason='Install the Liberation Sans system font before launching')
    without_lib = {k: v for k, v in manifest['files'].items() if k != lib}
    for override in [{'id': '../escape'}, {'id': 'dev.Bad'}, {'id': 'dev.'+'a'*64}, {'format': 2}, {'app': ''},
                     {'files': without_lib}, {'files': manifest['files'] | {'host-lib/libstd-0000000000000000.so': '0'*64}}]:
        wrong.write_text(json.dumps(manifest | override))
        reject(['--ro-bind', wrong, '/packed/manifest.json'])
    added = folder/'assets/extra.ttf'
    added.write_bytes(b'unlisted')
    reject()
    added.unlink()
    added.symlink_to('fonts/PackMono.ttf')
    reject()
    added.unlink()
    reject(['--unsetenv', 'HOME', '--unsetenv', 'XDG_DATA_HOME'], reason='Cannot prepare private app storage')
    assert not list((work/'data').iterdir())
    print('Package: invalid files, links, metadata and launch flags rejected before storage OK', flush=True)
    storage = work/'data/unikit-desktop/packages'/ID
    storage.mkdir(parents=True, mode=0o700)
    db = storage/'storage.sqlite'
    db.symlink_to('/tmp/other.sqlite')
    reject(reason='Cannot prepare private app storage')
    db.unlink()
    db.hardlink_to(wrong)
    reject(reason='Cannot prepare private app storage')
    db.unlink()
    storage.chmod(0o755)
    reject(reason='Cannot prepare private app storage')
    storage.rmdir()
    host = folder/'rn-host'
    host.chmod(0o644)
    try:
        reject(reason='Packaged runtime is not executable')
        assert not db.exists()
    finally:
        host.chmod(0o755)
    storage.rmdir()
    print('Package: unsafe storage and non-executable runtime refused OK', flush=True)


def verify_process(pid, wrapper, folder, dest):
    proc = Path('/proc')/str(pid)
    def identity():
        fields = (proc/'stat').read_text().rsplit(')', 1)[1].split()
        assert wrapper.poll() is None and int(fields[1]) == wrapper.pid and proc.stat().st_uid == os.getuid()
        assert (proc/'exe').samefile('/usr/bin/qemu-aarch64-static' if SYSROOT else folder/'rn-host')
        return fields[19]
    ticks = identity()
    lib, = (folder/'host-lib').glob('libstd-*.so')
    root = proc/'root'
    assert all(not (root/d).exists() for d in ['usr/bin', 'home', 'mnt', 'tmp/home/.rustup', 'dev/dri', 'dev/input'])
    path = Path(dest)/'host-lib'/lib.name
    assert (root/path.relative_to('/')).samefile(lib)
    ranges = [line.split(maxsplit=5) for line in (proc/'maps').read_text().splitlines() if '/libstd-' in line]
    assert ranges and all(int(row[4]) == lib.stat().st_ino and Path(row[5]) == path for row in ranges)
    if SYSROOT:
        host = folder/'rn-host'
        host_maps = [line.split(maxsplit=5) for line in (proc/'maps').read_text().splitlines() if line.endswith(dest+'/rn-host')]
        assert host_maps and all(int(row[4]) == host.stat().st_ino for row in host_maps)
    else:
        assert any('x' in row[1] for row in ranges)
    assert identity() == ticks
    print('Package: loaded bundled Rust std OK', flush=True)


def launch(work, folder, dest, label, out):
    lib = c.CDLL('libX11.so.6')
    lib.XOpenDisplay.restype = c.c_void_p
    with virtual_display(out) as display, ExitStack() as cleanup:
        conn = c.c_void_p(lib.XOpenDisplay(display.encode()))
        assert conn.value
        cleanup.callback(lib.XCloseDisplay, conn)
        env = dict(os.environ, DISPLAY=display)
        log = out/(label+'.log')
        with log.open('x') as sink, tempfile.TemporaryFile(dir=work) as info:
            args = sandbox(work, folder, dest, display)
            if label == 'Welcome back':
                args.extend(['--unsetenv', 'XDG_DATA_HOME', '--bind', work/'data', '/tmp/home/.local/share'])
            args.extend(['--as-pid-1', '--info-fd', str(info.fileno()), '--', dest+'/start'])
            app = sp.Popen(args, stdout=sink, stderr=sp.STDOUT, pass_fds=[info.fileno()])
            try:
                def frame(name):
                    image = out/(name+'.png')
                    deadline = time.monotonic()+12
                    while app.poll() is None and time.monotonic() < deadline:
                        if 'presented 800x600' in log.read_text(errors='replace'):
                            sp.run(['import', '-window', 'root', image], env=env, check=True, timeout=4)
                            def ocr(area, *effects):
                                crop = sp.check_output(['magick', image, '-crop', area, '+repage', *effects,
                                                        '-bordercolor', 'white', '-border', '10', 'png:-'], timeout=4)
                                return sp.check_output(['tesseract', 'stdin', 'stdout', '--psm', '7'], input=crop,
                                                       stderr=sp.DEVNULL, timeout=5).decode().strip()
                            if ocr('400x64+40+40') == name and ocr('240x96+40+104', '-colorspace', 'Gray', '-negate', '-threshold', '45%') == 'Save visit':
                                rgb = sp.check_output(['magick', image, '-depth', '8', 'rgb:-'], timeout=4)
                                pos = (260*800+120)*3
                                assert rgb[pos:pos+3].hex() == '147350'
                                ink = [i % 800 for i, red in enumerate(rgb[304*800*3:354*800*3:3]) if red < 100]
                                assert max(ink) > 225
                                return
                        time.sleep(.05)
                    raise RuntimeError(f'Package frame not seen: {image}')
                frame(label)
                info.seek(0)
                verify_process(json.load(info)['child-pid'], app, folder, dest)
                target = focus_window(lib, conn)
                if label == 'First launch':
                    xt = c.CDLL('libXtst.so.6')
                    xt.XTestFakeMotionEvent(conn, -1, 120, 140, 0)
                    for down in (1, 0):
                        xt.XTestFakeButtonEvent(conn, 1, down, 0)
                        lib.XSync(conn, 0)
                    frame('Visit saved')
                close(lib, conn, target)
                assert app.wait(timeout=8) == 0
            finally:
                if app.poll() is None:
                    app.kill()
                    app.wait()
        text = log.read_text(errors='replace')
        for marker in ('Stopped epoch=1 pending=0 retainedEmitters=0', 'Detached callbacks=0 modules=0',
                       'JS queue closed abandoned=0', 'Native module binding released', 'RN host status=0',
                       'TurboModule RNCAsyncStorage: installed'):
            assert text.splitlines().count(marker) == 1
        assert all(s not in text for s in ['Metro HMR ready', 'RN exception', 'JS pump:', 'presented 800x600 '])
        print('Package:', label, 'without source, CLI, rustup or project dependencies OK', flush=True)


if not __debug__:
    raise SystemExit('Package checks require Python assertions')
with tempfile.TemporaryDirectory(prefix='unikit-release-') as temp:
    work = Path(temp)
    out = Path(tempfile.mkdtemp(prefix='unikit-packed-'))
    print(out, flush=True)
    folder, manifest = package(work)
    folder = signed_install(work, folder)
    (work/'data').mkdir(mode=0o700)
    controls(work, folder, manifest)
    launch(work, folder, '/opt/First location', 'First launch', out)
    moved = work/'Moved'
    folder.rename(moved)
    launch(work, moved, '/srv/다른 경로/App', 'Welcome back', out)
    storage = work/'data/unikit-desktop/packages'/ID
    assert storage.stat().st_mode & 0o777 == 0o700
    db = sqlite3.connect((storage/'storage.sqlite').as_uri()+'?mode=ro', uri=True)
    try:
        assert db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
        assert db.execute('SELECT key,value FROM entries').fetchall() == [('visit', 'saved')]
    finally:
        db.close()
    assert manifest['files'] == {str(p.relative_to(moved)): digest(p) for p in moved.rglob('*') if p.is_file() and p.name != 'manifest.json'}
    print('Package: read-only relocation, private persistent storage and clean shutdown OK')
