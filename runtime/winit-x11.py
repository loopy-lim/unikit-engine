import hashlib
import os
from pathlib import Path
import subprocess as sp
import tempfile

runtime = Path(__file__).resolve().parent
build = runtime.parent / '.build'
cache = Path(os.environ.get('CARGO_HOME', Path.home() / '.cargo')) / 'registry/cache'
version = 'winit-0.30.13'
checksum = 'a6755fa58a9f8350bd1e472d4c3fcc25f824ec358933bba33306d0b63df5978d'
for path in cache.glob(f'*/{version}.crate'):
    archive = path.read_bytes()
    if hashlib.sha256(archive).hexdigest() == checksum:
        break
else:
    raise SystemExit('Missing or invalid winit 0.30.13 archive; run bun run bootstrap')

target = build / 'winit-linux'
with tempfile.TemporaryDirectory(dir=build, prefix='winit.') as tmp:
    sp.run(['bsdtar', '-xf', '-', '-C', tmp], input=archive, check=True)
    source = Path(tmp) / version
    for patch in ('winit-x11.patch', 'winit-wayland.patch'):
        sp.run(['patch', '-p1', '--fuzz=0', '--batch', '-i', runtime / patch], cwd=source, check=True)
    if target.is_symlink():
        raise SystemExit('Unexpected winit build symlink')
    if not target.exists():
        source.rename(target)
    elif sp.run(['diff', '-qr', '--no-dereference', source, target]).returncode:
        raise SystemExit('Modified winit build copy; remove .build/winit-linux and rebuild')

selected = sp.check_output(['cargo', 'tree', '--locked', '--offline', '--features', 'runtime',
                            '--prefix', 'none', '--depth', '0', '-i', 'winit'], cwd=runtime, text=True)
if selected.strip() != f'winit v0.30.13 ({target})':
    raise SystemExit('Expected the pinned Linux winit build in the runtime dependency graph')
print('WINIT_X11_OK')
print('WINIT_WAYLAND_OK')
