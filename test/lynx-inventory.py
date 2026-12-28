import collections
import hashlib
import json
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
source = Path(sys.argv[1]) if len(sys.argv) > 1 else root/'.build/lynx-ref/tree.json'
tree = json.loads(source.read_bytes())
if tree['sha'] != 'efcad1ae9d18fc2f773763b7090826d943290bbb' or tree['truncated']:
    raise SystemExit('Expected complete pinned Lynx tree')
files = sorted((entry['path'], entry['sha']) for entry in tree['tree'] if entry['type'] == 'blob')
manifest = ''.join(f'{path}\t{sha}\n' for path, sha in files)
if hashlib.sha256(manifest.encode()).hexdigest() != '6a0f12551d7f50af464fa73adf4e6187ab0a2293a77d11457042fd89c585fc7e':
    raise SystemExit('Unexpected Lynx file manifest')

routes = {}
for line in (root/'docs/lynx-gaps.md').read_text().splitlines():
    if line.startswith('| L'):
        key, paths, status, check = (cell.strip() for cell in line.strip('|').split('|'))
        if not status or not check:
            raise SystemExit(f'Incomplete row {key}')
        for prefix in paths.replace('`', '').split():
            if prefix in routes:
                raise SystemExit(f'Duplicate prefix: {prefix}')
            routes[prefix] = key
counts = collections.Counter()
used = set()
for path, sha in files:
    parts = path.split('/')
    candidates = ['/'.join(parts[:n]) for n in range(len(parts), 0, -1)]
    if len(parts) == 1:
        candidates.append('.')
    prefix = next((candidate for candidate in candidates if candidate in routes), None)
    if not prefix:
        raise SystemExit(f'Unclassified: {path}')
    used.add(prefix)
    key = routes[prefix]
    counts[key] += 1
    if '--files' in sys.argv[2:]:
        print(f'{key}\t{path}\t{sha}')
if used != routes.keys():
    raise SystemExit(f'Unused paths: {sorted(routes.keys() - used)}')
for key, count in sorted(counts.items()):
    print(key, count, file=sys.stderr)
print(f'{sum(counts.values())} files, {len(counts)} groups', file=sys.stderr)
