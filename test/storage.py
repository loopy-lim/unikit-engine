import ctypes as c
import hashlib
import json
import shutil
import sqlite3
import subprocess as sp
import tempfile
import time
from pathlib import Path
from smoke import smoke

seed = {'plain': 'original', 'plain\0tail': 'a\0b', '': '\0', 'é': '🎉', 'e\u0301': '한글', '\ufeffkey': '\ufeff한\0🎉'}
final = {'final\0key': '한\0🎉'}


def exercise(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')
    log = out/'host.log'
    identity = hashlib.sha256(json.dumps([str(project), 'StorageTest'], separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()
    file = out/'data/unikit-desktop'/identity/'storage.sqlite'
    file.resolve(strict=True).relative_to((out/'data').resolve(strict=True))
    assert file.is_file() and not file.is_symlink()
    db = sqlite3.connect(file.as_uri()+'?mode=rw', uri=True, timeout=0, isolation_level=None)
    try:
        assert db.execute('PRAGMA journal_mode').fetchone() == ('delete',)
        for i, step in enumerate(('seed', 'trigger', 'commit', 'locked', 'recover')):
            if step == 'trigger':
                db.execute("CREATE TRIGGER fail_second BEFORE DELETE ON entries WHEN OLD.key='é' BEGIN SELECT RAISE(ABORT,'test'); END")
            if step == 'commit':
                db.execute('BEGIN')
                assert dict(db.execute('SELECT key,value FROM entries')) == seed
            if step == 'locked':
                db.execute('BEGIN EXCLUSIVE')
            xt.XTestFakeMotionEvent(conn, -1, 120, 110 + i*80, 0)
            for down in (1, 0):
                xt.XTestFakeButtonEvent(conn, 1, down, 0)
                lib.XSync(conn, 0)
                time.sleep(.05)
            deadline = time.monotonic() + 8
            while app.poll() is None and time.monotonic() < deadline:
                text = log.read_text(errors='replace')
                if f'Storage {step} ok' in text:
                    break
                if f'Storage {step} failed' in text:
                    raise RuntimeError(f'{mode} storage {step} failed')
                time.sleep(.03)
            else:
                raise RuntimeError(f'{mode} storage {step} missing')
            if db.in_transaction:
                db.execute('ROLLBACK')
            if step == 'trigger':
                db.execute('DROP TRIGGER fail_second')
            assert dict(db.execute('SELECT key,value FROM entries')) == (final if step == 'recover' else seed)
    finally:
        db.close()
    sp.run(['import', '-window', 'root', out/'storage-recovered.png'], check=True, env=env, timeout=5)

    def verify():
        text = log.read_text(errors='replace')
        assert text.count('TurboModule RNCAsyncStorage: installed') == 1 and 'storageGetterMarker7' not in text
        reader = sqlite3.connect(file.as_uri()+'?mode=ro', uri=True, timeout=0)
        try:
            assert reader.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
            assert dict(reader.execute('SELECT key,value FROM entries')) == final
        finally:
            reader.close()
        print(mode, 'AsyncStorage: exact strings, callbacks, atomic removal, lock recovery and persisted state OK')
    return None, verify


with tempfile.TemporaryDirectory(prefix='unikit-storage-') as temp:
    project = Path(temp).resolve()
    fixture = Path(__file__).with_suffix('')
    for name in ('package.json', 'bun.lock', 'index.js'):
        shutil.copyfile(fixture/name, project/name)
    (project/'app.json').write_text('{"name":"StorageTest"}')
    (project/'babel.config.js').write_text("module.exports = {presets:['module:@react-native/babel-preset']};")
    sp.run(['bun', 'install', '--ignore-scripts', '--frozen-lockfile', '--backend=copyfile'], cwd=project, check=True, stdout=sp.DEVNULL)
    assert (fixture/'bun.lock').read_bytes() == (project/'bun.lock').read_bytes()
    for mode in ('dev', 'aot', 'run'):
        smoke(mode, str(project), 'Storage', exercise)
