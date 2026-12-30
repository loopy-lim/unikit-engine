import os
from pathlib import Path
import struct
import subprocess
import tempfile

plugin = Path(__file__).resolve().parents[2] / 'examples/rustra-peer'
with tempfile.TemporaryDirectory(prefix='unikit-alsa-') as directory:
    root = Path(directory)
    os.mkfifo(root / 'camera.rgb', 0o600)
    (root / 'in.raw').write_bytes(struct.pack('<960h', *range(-480, 480)))
    config = root / 'alsa.conf'
    config.write_text('''pcm.null { type null }
pcm.input { type file slave.pcm "null" file "/dev/null" infile "in.raw" format "raw" }
pcm.output { type file slave.pcm "null" file "out.raw" format "raw" }
pcm.!default { type asym playback.pcm "output" capture.pcm "input" }
'''.replace('"in.raw"', f'"{root}/in.raw"').replace('"out.raw"', f'"{root}/out.raw"'))
    env = dict(os.environ, UNIKIT_PEER_SOURCE='alsa-rgb', UNIKIT_ENGINE_APP_DATA=directory,
               ALSA_CONFIG_PATH=str(config))
    subprocess.run(['cargo', 'test', 'isolated_devices', '--', '--ignored'], cwd=plugin, env=env, check=True)
