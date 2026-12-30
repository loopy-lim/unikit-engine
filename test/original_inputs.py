import hashlib


def verify(project, expected, template=False):
    files = ['App.tsx', 'app.json', 'index.js']
    if not template:
        files.extend(['babel.config.js', 'metro.config.js', 'package.json', 'package-lock.json'])
        files.extend(p.relative_to(project).as_posix() for p in (project/'src').rglob('*') if p.is_file())
    digest = hashlib.sha256()
    for name in sorted(files):
        path = project/name
        if path.is_symlink() or not path.resolve().is_relative_to(project):
            raise RuntimeError(f'Unexpected source path: {path}')
        digest.update(f'{hashlib.sha256(path.read_bytes()).hexdigest()}  {name}\n'.encode())
    if digest.hexdigest() != expected:
        raise RuntimeError(f'Original inputs changed: {project}')
    print(project.name, len(files), 'original inputs verified', flush=True)


def verify_apps(hello, rider, rates):
    verify(hello, 'a20347bf7e524cf04f859672c77eb96e2876d97262694416e6d0f9570f00f65b', template=True)
    verify(rider, '5c8d72afcb9d09288f03a46536c3078ab7ddc09b90f0de50436817e084e4722b')
    verify(rates, '2856afa8ebe6edb383c7e4f83e33e89c0293c38138d5076ef293d757a6492679')
