import sys
import gi

gi.require_version('Gdk', '3.0')
gi.require_version('Gtk', '3.0')
from gi.repository import Gdk, Gtk

clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
if len(sys.argv) == 1:
    print(clipboard.wait_for_text(), end='')
else:
    clipboard.set_text(sys.argv[1], -1)
    print('ready', flush=True)
    Gtk.main()
