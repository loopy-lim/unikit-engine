import sys
import gi

gi.require_version('Gdk', '3.0')
gi.require_version('Gtk', '3.0')
from gi.repository import Gdk, Gtk

LIMIT = 1048576
MARK = 'UNIKIT-CLIP-EDGE'
EXACT = MARK + '🙂' * ((LIMIT - len(MARK)) // 4)
PAYLOADS = {'small': '가나다🙂', 'exact': EXACT, 'over': EXACT + 'x'}
clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
if sys.argv[1:] == ['read']:
    sys.stdout.buffer.write((clipboard.wait_for_text() or '').encode('utf-8'))
elif len(sys.argv) == 3 and sys.argv[1] == 'own' and sys.argv[2] in PAYLOADS:
    payload = PAYLOADS[sys.argv[2]]
    clipboard.set_text(payload, -1)
    print(f'ready bytes={len(payload.encode("utf-8"))}', flush=True)
    Gtk.main()
else:
    sys.exit('usage: peer.py read | own small|exact|over')
