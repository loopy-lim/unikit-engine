import argparse
import collections
import hashlib
from pathlib import Path
import re
import sys
import tarfile

ROOT = Path(__file__).resolve().parents[1]
REV = '292a3489fbffc1002c8f6b70df44212d704f5316'
MANIFEST = '51f15f30ce08f1bea4e3964b8a3caabb83dfea0b5d30ba6902276aa83228873d'
ALIASES = {'linux': 'nsh-platform-linux', 'core': 'nsh-core', 'base': 'nsh-base', 'engine': 'nsh-engine'}


def sources(path):
    files = {}
    with tarfile.open(path, 'r:gz') as archive:
        if archive.pax_headers.get('comment') != REV:
            raise SystemExit('Expected pinned NSH revision')
        for entry in archive:
            if entry.isdir():
                continue
            root, _, name = entry.name.partition('/')
            if root != f'nsh-{REV}' or not entry.isfile() or not name or name in files:
                raise SystemExit(f'Invalid NSH archive entry: {entry.name}')
            with archive.extractfile(entry) as stream:
                files[name] = hashlib.file_digest(stream, 'sha256').hexdigest()
    manifest = ''.join(f'{p}\t{files[p]}\n' for p in sorted(files))
    if hashlib.sha256(manifest.encode()).hexdigest() != MANIFEST:
        raise SystemExit('Unexpected NSH file manifest')
    return files


def coverage():
    routes = {}
    groups = set()
    for line in (ROOT/'docs/nsh-coverage.md').read_text().splitlines():
        if not line.startswith('| N'):
            continue
        key, topic, paths, status, check = (s.strip() for s in line.strip('|').split('|'))
        if not re.fullmatch('N[0-9]{2}', key) or key in groups or not all([topic, paths, status, check]):
            raise SystemExit(f'Invalid coverage row: {key}')
        groups.add(key)
        for prefix in paths.replace('`', '').split():
            alias, sep, suffix = prefix.partition(':')
            if sep:
                prefix = f'crates/{ALIASES[alias]}/src/{suffix}'
            if prefix in routes:
                raise SystemExit(f'Duplicate NSH path: {prefix}')
            routes[prefix] = key
    return routes


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('archive', nargs='?', type=Path, default=ROOT/'.build/nsh-ref/src.tgz')
    parser.add_argument('--files', action='store_true')
    args = parser.parse_args()
    files = sources(args.archive)
    routes = coverage()
    counts = collections.Counter()
    used = set()
    for path, sha in sorted(files.items()):
        candidate = Path(path)
        while str(candidate) not in routes:
            if candidate.parent == Path('.'):
                if '/' in path or '.' not in routes:
                    raise SystemExit(f'Unclassified NSH path: {path}')
            candidate = candidate.parent
        prefix = str(candidate)
        used.add(prefix)
        counts[routes[prefix]] += 1
        if args.files:
            print(routes[prefix], path, sha, sep='\t')
    if used != routes.keys():
        raise SystemExit(f'Unused NSH paths: {sorted(routes.keys() - used)}')
    for key, count in sorted(counts.items()):
        print(key, count, file=sys.stderr)
    print(f'{len(files)} files, {len(counts)} groups', file=sys.stderr)


if __name__ == '__main__':
    main()
