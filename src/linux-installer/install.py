from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import stat
import sys
import tempfile
import zipfile


SHARED = {'start', 'app.bundle.js', 'runtime.json', 'init.js'}
ENGINE_FILES = {'skia': {'unikit-skia'},
                'clay': {'unikit-fabric', 'unikit-hermes', 'clay-sdk/lib/liblynx.so', 'clay-sdk/data/icudtl.dat'}}
EXECUTABLES = {'start', 'unikit-skia', 'unikit-fabric', 'unikit-hermes'}


def validate(archive):
    names = set()
    for entry in archive.infolist():
        name = entry.filename
        if (not stat.S_ISREG(entry.external_attr >> 16) or name != entry.orig_filename
                or '\\' in name or any(p in ('', '.', '..') for p in name.split('/'))
                or name in names or name.split('/')[0] in ('menu.desktop', '.unikit-id')):
            raise ValueError(f'Unsafe package entry: {name!r}')
        names.add(name)
    if not SHARED <= names or any(not archive.getinfo(n).file_size for n in SHARED):
        raise ValueError('Incomplete Hermes Fabric package')
    info = json.loads(archive.read('runtime.json'))
    expected = dict(target='linux', arch='x64', runtime='hermes-fabric')
    if (not isinstance(info, dict) or info.get('packaging') is not True or not isinstance(info.get('engine'), str)
            or info['engine'] not in ENGINE_FILES or any(info.get(k) != v for k, v in expected.items())):
        raise ValueError('Expected a packaged Linux x64 Hermes Fabric app')
    required = ENGINE_FILES[info['engine']]
    if not required <= names or any(not archive.getinfo(n).file_size for n in required):
        raise ValueError('Incomplete Hermes Fabric package')
    app, key = info.get('app'), info.get('id')
    if (not isinstance(key, str) or len(key) > 239 or '.' not in key
            or not all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', part)
                       for part in key.split('.'))):
        raise ValueError('Invalid application ID')
    if not isinstance(app, str) or not app.strip() or not app.isprintable():
        raise ValueError('Invalid application name')
    if info.get('files') != sorted(names - {'runtime.json'}):
        raise ValueError('Package inventory mismatch; rebuild with unikit package')
    extra_execs = info.get('executables', [])
    if (not isinstance(extra_execs, list)
            or not all(isinstance(name, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}', name)
                       and name in names for name in extra_execs)):
        raise ValueError('Invalid package executables manifest')
    return key, app, set(extra_execs)


def directory(path):
    if '..' in path.parts:
        raise ValueError('Unsafe installation directory')
    for part in [*reversed(path.parents), path]:
        part.mkdir(mode=0o700, exist_ok=True)
        status = part.lstat()
        if (not stat.S_ISDIR(status.st_mode) or status.st_uid not in (0, os.getuid())
                or (status.st_mode & 0o022 and not status.st_mode & stat.S_ISVTX)):
            raise ValueError(f'Unsafe installation directory: {part}')
    if not stat.S_ISDIR(status.st_mode) or status.st_uid != os.getuid() or status.st_mode & 0o022:
        raise ValueError(f'Unsafe installation directory: {path}')
    return path


def previous(current, key):
    if not os.path.lexists(current):
        return None
    if not current.is_symlink() or not re.fullmatch(r'release-[a-z0-9_]{8}', os.readlink(current)):
        raise ValueError('Not a managed installation')
    release = current.parent / os.readlink(current)
    marker = release / '.unikit-id'
    if (release.is_symlink() or not release.is_dir() or marker.is_symlink()
            or not marker.is_file() or marker.read_text() != key):
        raise ValueError('Unrecognized installed release')
    return release


@contextmanager
def locked(root):
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


def install(archive, uninstall):
    key, app, extra_execs = validate(archive)
    base = Path(os.getenv('XDG_DATA_HOME', ''))
    if not base.is_absolute():
        base = Path(os.environ['HOME']) / '.local/share'
    if not base.is_absolute() or not str(base).isprintable() or re.search(r'["`$%\\]', str(base)):
        raise ValueError('Unsupported desktop installation path')
    directory(base)
    root = directory(base / 'unikit-apps')
    menu = directory(base / 'applications') / f'unikit-{key}.desktop'
    current = root / key
    with locked(root):
        old = previous(current, key)
        linked = os.path.lexists(menu)
        if linked and (not menu.is_symlink() or os.readlink(menu) != str(current / 'menu.desktop')):
            raise ValueError(f'Desktop entry already exists: {menu}')
        if uninstall:
            if linked:
                menu.unlink()
            if old:
                current.unlink()
                shutil.rmtree(old)
            return
        release = Path(tempfile.mkdtemp(prefix='release-', dir=root))
        try:
            for entry in archive.infolist():
                path = release / entry.filename
                path.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(entry) as source, path.open('xb') as dest:
                    shutil.copyfileobj(source, dest)
                if entry.filename in EXECUTABLES or entry.filename in extra_execs:
                    path.chmod(0o700)
            (release / '.unikit-id').write_text(key)
            name = app.strip().replace('\\', '\\\\')
            (release / 'menu.desktop').write_text(
                f'[Desktop Entry]\nType=Application\nName={name}\nExec="{current}/start"\nTerminal=false\n',
                encoding='utf-8')
            with tempfile.TemporaryDirectory(dir=root) as work:
                link = Path(work) / 'next'
                link.symlink_to(release.name)
                if not linked:
                    menu.symlink_to(current / 'menu.desktop')
                try:
                    link.replace(current)
                except OSError:
                    if not linked:
                        menu.unlink()
                    raise
        finally:
            if not current.is_symlink() or os.readlink(current) != release.name:
                shutil.rmtree(release)
        if old:
            shutil.rmtree(old)


def main():
    if sys.argv[2:] not in ([], ['--uninstall']):
        raise ValueError('Usage: INSTALLER.run [--uninstall]')
    if sys.platform != 'linux' or platform.machine() != 'x86_64' or os.geteuid() == 0:
        raise ValueError('Run as a regular Linux x64 user, without sudo')
    os.umask(0o077)
    with open(sys.argv[1], 'rb') as source:
        source.seek(-SIZE, os.SEEK_END)
        digest = hashlib.sha256()
        while chunk := source.read(1024 * 1024):
            digest.update(chunk)
        if digest.hexdigest() != SHA256:
            raise ValueError('Installer payload checksum mismatch')
        with zipfile.ZipFile(source) as archive:
            install(archive, bool(sys.argv[2:]))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, zipfile.BadZipFile) as error:
        sys.exit(f'Installer failed: {error}')
