import hashlib
import json
import os
from pathlib import Path


def source_hash(project):
    digest = hashlib.sha256()
    for root, children, files in os.walk(project):
        directory = Path(root)
        children[:] = sorted(name for name in children if name not in {'.git', 'node_modules'})
        for name in sorted(files):
            path = directory/name
            if path.is_symlink() or not path.is_file():
                raise RuntimeError(f'Unexpected original input: {path}')
            digest.update(path.relative_to(project).as_posix().encode() + b'\0')
            with path.open('rb') as stream:
                digest.update(hashlib.file_digest(stream, 'sha256').digest())
    return digest.hexdigest()


def verify_source(project, expected):
    if source_hash(project) != expected:
        raise RuntimeError(f'Original inputs changed: {project}')
    print(project.name, 'original inputs verified', flush=True)


def corpus(path):
    catalog = json.loads(Path(__file__).with_name('originals.json').read_text())
    roots = json.loads(path.read_text())
    if not roots or not isinstance(roots, dict) or not roots.keys() <= catalog.keys():
        raise ValueError('Expected known original app keys mapped to installed project paths')
    return {name: {**catalog[name], 'project': (path.parent/root).resolve(strict=True),
                   'tests': [globals()[test] for test in catalog[name]['tests']]}
            for name, root in roots.items()}


def reader(click, expect):
    expect('Welcome.*reader')
    click(400, 555)
    expect('Choose a theme.*Lavender.*Charcoal')


def expense(click, expect):
    expect('Nothing yet')
    click(400, 566)
    expect('Recharge.*Transfer')
    click(401, 372)
    click(392, 555)
    restored_expense(click, expect)


def restored_expense(click, expect):
    expect('Payment.*Cash.*2', absent='Nothing yet')


def onboarding(click, expect):
    expect('Descubre tu zona')
    click(398, 475)
    expect('Reserva y pide')
    click(398, 475)
    expect('Tu negocio')


def settings(click, expect):
    expect('Next Silent Window')
    click(706, 562)
    expect('Settings.*Location.*Quick Controls')


def players(click, expect):
    expect('Roll the dice')
    click(400, 440)
    expect('GAME MODES.*2 Players.*3 Players')


def keyboard(click, expect):
    expect('Tap here.*Tap the input')
    click(170, 121, 'hello')
    expect('hello.*Tap the input', absent='Tap here')
    click(170, 121, '\b' * 5)
    expect('Tap here.*Tap the input', absent='hello')


def shift(click, expect):
    expect('SHIFT FEEL.*RPM', absent='850')
    click(743, 25)
    expect('SHIFT FEEL.*850')


def theme(click, expect):
    expect('GITHUB EXPLORER.*system')
    click(744, 33)
    expect('Appearance.*Choose how')
    click(405, 399)
    restored_theme(click, expect)


def restored_theme(click, expect):
    expect('GITHUB EXPLORER.*Dark.*REPOSITORY SEARCH')


def cove_permissions(click, expect):
    expect('My phone.*Host a call.*Join a call', absent='Permission needed')
    click(180, 286, '\b' * 8 + 'studio')
    expect('studio.*Host a call', absent='My phone')
    click(395, 447)
    expect('studio.*Permission needed.*Camera.*Microphone', absent='Join a call')


def edit_password(click, expect):
    expect(r'Ema\w*\s+Pa\w*')
    click(55, 212, 'example')
    expect(r'example\s+Pa\w*')
    click(70, 285, 'testing')
    expect('example', absent=r'Pa\w*|testing')
    click(120, 285, '\b' * 7)
    expect(r'example\s+Pa\w*', absent='testing')
    click(100, 220, '\b' * 7)
    expect(r'Ema\w*\s+Pa\w*', absent='example')


def sqlite_visit(click, expect):
    expect('No visits yet')
    click(752, 43)
    expect('Log a visit.*SHOP NAME')
    click(161, 202, 'sunmarket')
    expect('sunmarket')
    click(382, 392, wheel=9)
    expect('NOTES', absent='Log a visit')
    click(399, 535)
    restored_sqlite(click, expect)


def restored_sqlite(click, expect):
    expect('FIELD LOG.*sunmarket.*Interested')


def mmkv_visit(click, expect):
    expect('No visits logged today')
    click(396, 461)
    expect('Log a Visit.*Shop Name')
    click(120, 166, 'sunmarket')
    expect('sunmarket')
    click(391, 433, wheel=12)
    expect('Take Photo.*Gallery', absent='Shop Name')
    click(397, 537)
    expect('Recorded Today|General Store', absent='Shop Name.*sunmarket')
    click(24, 19)
    restored_mmkv(click, expect)


def restored_mmkv(click, expect):
    expect('Recorded Today.*sunmarket', absent='No visits logged today')


def offline_visit(click, expect):
    expect('Works Without Signal.*Kaveri')
    click(170, 117, 'kaveri')
    expect('kaveri.*Show all', absent='Vignesh')
    click(610, 116)
    expect('Vignesh')
    click(725, 548)
    expect('Add Shop Visit.*Shop Name')
    click(220, 207, 'studio')
    expect('studio')
    click(140, 340)
    click(400, 440, wheel=15)
    expect('Notes.*Optional', absent='Shop Name')
    click(393, 529)
    restored_offline(click, expect)


def restored_offline(click, expect):
    expect('Works Without Signal.*studio', absent='Base module not found')


def guest(click, expect):
    expect('Chatter.*Password', absent='Guest mode creates')
    click(650, 213)
    expect('Guest mode creates a temporary account')
    click(144, 322, 'studio')
    expect('studio.*Guest mode')


def local_signin(click, expect):
    expect('Remember me.*Not signed in')
    click(140, 82, 'studio')
    expect('studio.*Not signed in')
    click(380, 187)
    expect('Welcome.*studio.*Rating.*Message')


def palettes(click, expect):
    expect('Connecting to Spotify.*Library')
    click(694, 564)
    expect('Instant palettes.*OLED')
    click(301, 552)
    expect('Custom CSS.*Mapped through')


def registration(click, expect):
    expect('Login.*Create an account')
    click(128, 281, 'studio')
    expect('Login.*studio.*Password')
    click(424, 483)
    expect('Create account.*Owner Name.*Mobile')


def wishlist(click, expect):
    expect('Create Your Account.*Enter Your Name')
    click(177, 201)
    expect('Login to your Account.*Enter your Password', absent='Enter Your Name')


def display_contents(click, expect):
    expect('contents.*none.*flex', absent='running')
    click(399, 94)
    expect('contents.*running')
    expect('1000 wrappers mounted and unmounted')
