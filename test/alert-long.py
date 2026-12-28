import ctypes as c
import subprocess as sp
import time
from access import run_access
from smoke import focus_window


def exercise(out, lib, conn, env, app):
    xt = c.CDLL('libXtst.so.6')
    focus_window(lib, conn)
    log = out/'host.log'

    def key(name):
        code = lib.XKeysymToKeycode(conn, lib.XStringToKeysym(name.encode()))
        for down in (1, 0):
            xt.XTestFakeKeyEvent(conn, code, down, 0)
        lib.XSync(conn, 0)

    def check(name, expected):
        image = out/f'long-alert-{name}.png'

        def crop(rect):
            return sp.check_output(['magick', image, '-crop', rect, '-depth', '8', 'rgb:-'], timeout=5)

        end = time.monotonic() + 4
        while app.poll() is None and time.monotonic() < end:
            sp.run(['import', '-window', 'root', image], env=env, check=True, timeout=5)
            header, actions = crop('420x280+190+16'), crop('420x242+190+340')
            if expected(header, actions):
                return header, actions
            time.sleep(.04)
        raise RuntimeError(f'Long alert {name} failed: {image}')

    blue = bytes.fromhex('2455c6')
    top, last = check('open', lambda h, a: a.count(blue) > 13000)
    xt.XTestFakeMotionEvent(conn, -1, 320, 150, 0)
    for down in (1, 0):
        xt.XTestFakeButtonEvent(conn, 5, down, 0)
    lib.XSync(conn, 0)
    wheel, _ = check('wheel', lambda h, a: h != top and a == last)
    key('Page_Down')
    check('page', lambda h, a: h not in (wheel, top) and a == last)
    key('Page_Up')
    check('previous', lambda h, a: h == wheel and a == last)
    key('Home')
    check('first', lambda h, a: h == wheel and a != last and a.count(blue) > 9000)
    def answered(header, actions):
        if blue in actions or 'A Long answer=1\n' not in log.read_text(errors='replace'):
            return False
        label = sp.check_output(['magick', out/'long-alert-answered.png', '-crop', '230x40+0+0',
                                 '-bordercolor', 'white', '-border', '10', '-resize', '300%', 'png:-'], timeout=5)
        text = sp.check_output(['tesseract', 'stdin', 'stdout', '--psm', '7'], input=label, stderr=sp.DEVNULL, timeout=5)
        return text.strip() == b'A Long answer=1'

    key('Return')
    check('answered', answered)
    print('Alert: pre-mount request, long text and independent choice scrolling OK', flush=True)


if __name__ == '__main__':
    run_access(__file__, '../runtime/js', 'LongAlert', 'Read this first', exercise)
