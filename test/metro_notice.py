import subprocess as sp

TITLE = 'Metro update failed'
MESSAGE = 'Check the terminal, fix the error and save again.'


def notice_frame(rgb, width, x, y, w, h):
    left = x + (w - 420)//2
    top = y + (h - 144)//2
    stride = width * 3
    start = stride*top + 3*left
    rows = [rgb[i:i+420*3] for i in range(start, start+144*stride, stride)]
    white = b'\xff'*3
    edge = b''.join(row[1200:1203] for row in rows)
    if edge != white*88 + bytes.fromhex('2455c6')*40 + white*16 or rows[16] != white*420:
        return False
    sheet = b''.join(rows)
    for crop, expected, filters in [('388x70+16+14', [TITLE, MESSAGE], []),
                                    ('376x36+22+90', ['Dismiss'], ['-negate', '-threshold', '50%'])]:
        image = sp.check_output(['magick', '-size', '420x144', '-depth', '8', 'rgb:-', '-crop', crop, '+repage',
                                 '-colorspace', 'gray', *filters, '-bordercolor', 'white', '-border', '9',
                                 '-resize', '300%', 'png:-'], input=sheet, timeout=5)
        text = sp.check_output(['tesseract', 'stdin', 'stdout', '--psm', '6' if not filters else '7'],
                               input=image, stderr=sp.DEVNULL, timeout=5).decode()
        if text.strip().splitlines() != expected:
            raise RuntimeError('Unexpected Metro notice text')
    return True
