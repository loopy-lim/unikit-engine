import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import sys
import tempfile
import zipfile


runtime = Path(__file__).with_name('install.py')
validate = runpy.run_path(str(runtime))['validate']


def files(directory):
    for path in directory.iterdir():
        if path.is_symlink() or not (path.is_dir() or path.is_file()):
            raise ValueError(f'Unsupported package file: {path}')
        if path.is_dir():
            yield from files(path)
        else:
            yield path


def build(source, output):
    if source.is_symlink() or not source.is_dir():
        raise ValueError('Expected a package directory')
    if source.resolve() in (output.parent.resolve() / output.name).parents:
        raise ValueError('Output must be outside the package')
    paths = sorted(files(source))
    inventory = [p.relative_to(source).as_posix() for p in paths if p != source / 'runtime.json']
    manifest = json.loads((source / 'runtime.json').read_text())
    if not isinstance(manifest, dict) or manifest.get('files') != inventory:
        raise ValueError('Package inventory mismatch; rebuild with unikit package')
    with tempfile.TemporaryFile(dir=output.parent) as payload:
        with zipfile.ZipFile(payload, 'w', zipfile.ZIP_DEFLATED) as archive:
            for path in paths:
                archive.write(path, path.relative_to(source).as_posix())
        with zipfile.ZipFile(payload) as archive:
            validate(archive)
        size = payload.seek(0, os.SEEK_END)
        payload.seek(0)
        digest = hashlib.sha256()
        while chunk := payload.read(1024 * 1024):
            digest.update(chunk)
        with tempfile.NamedTemporaryFile(dir=output.parent) as installer:
            installer.write(b"#!/bin/sh\nexec /usr/bin/python3 -IS - \"$0\" \"$@\" <<'UNIKIT_END'\n")
            installer.write(f'SIZE = {size}\nSHA256 = "{digest.hexdigest()}"\n'.encode())
            installer.write(runtime.read_bytes())
            installer.write(b'\nUNIKIT_END\n')
            payload.seek(0)
            shutil.copyfileobj(payload, installer)
            installer.flush()
            os.fchmod(installer.fileno(), 0o700)
            os.link(installer.name, output)


try:
    build(Path(sys.argv[1]), Path(sys.argv[2]))
except (OSError, ValueError, zipfile.BadZipFile) as error:
    sys.exit(f'Cannot build installer: {error}')
