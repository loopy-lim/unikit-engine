import os
import sys
from argparse import ArgumentParser
from pathlib import Path
from platform import machine, system
from shutil import copyfile
from subprocess import check_output, run
from tempfile import TemporaryDirectory

here = Path(__file__).resolve().parent
runtime = here.parents[1] / 'runtime'


def output(*args):
    return check_output(args, cwd=runtime, text=True, timeout=20).strip()


def compile_file(*args):
    run(args, cwd=runtime, check=True, timeout=60)


def inspect(path, arch, fmt, symbol, kind):
    fields = output('llvm-readobj', '--file-headers', path).splitlines()
    if f'Arch: {arch}' not in fields or 'AddressSize: 64bit' not in fields or not any(
            line.startswith('Format: ' + fmt) for line in fields):
        raise SystemExit(f'Wrong target: {path.name}')
    names = output('llvm-nm', '--format=posix', path).splitlines()
    if not any(line.split()[:2] == [symbol, kind] for line in names):
        raise SystemExit(f'Missing {symbol} ({kind}): {path.name}')


def layout(path, os):
    section = '__wire' if os == 'apple-darwin' else '.wire'
    lines = output('llvm-objdump', '-s', '-j', section, path).splitlines()
    rows = [line.split()[1:5] for line in lines if line.startswith(' ')]
    data = bytes.fromhex(''.join(word for row in rows for word in row))
    if len(data) != 32 * 8:
        raise SystemExit(f'Invalid layout table: {path.name}')
    return data


def link_library(linker, target, standard, client, rust, destination):
    name = f'{target}-{standard}'
    if target.endswith('apple-darwin'):
        lib = client.parent / f'{name}.dylib'
        arch = 'arm64' if target.startswith('aarch64') else 'x86_64'
        compile_file(linker, '-flavor', 'darwin', '-arch', arch, '-platform_version', 'macos', '13.0', '13.0',
                     '-dylib', '-install_name', '@rpath/' + lib.name, '-exported_symbol', '_exercise',
                     '-exported_symbol', '_abi_probe', '-o', lib, client, rust)
        exports = output('llvm-objdump', '--macho', '--exports-trie', lib).split()
        valid = {'_exercise', '_abi_probe'} <= set(exports) and not output('llvm-nm', '-u', lib)
    else:
        lib = client.parent / f'{name}.dll'
        compile_file(linker, '-flavor', 'link', '/nodefaultlib', '/dll', '/noentry', '/export:exercise',
                     '/export:abi_probe', '/out:' + str(lib), client, rust)
        headers = output('llvm-readobj', '--file-headers', '--coff-exports', lib).splitlines()
        valid = {'ImportTableRVA: 0x0', 'Name: exercise', 'Name: abi_probe'} <= {line.strip() for line in headers}
    if not valid:
        raise SystemExit(f'Invalid ABI library: {lib.name}')
    if destination:
        copyfile(lib, destination / lib.name)
    return lib


def check(folder, arch, os, sysroot, linker, destination):
    target = f'{arch}-{os}'
    fmt = {'unknown-linux-gnu': 'elf64-', 'apple-darwin': 'Mach-O ', 'pc-windows-msvc': 'COFF-'}[os]
    symbol = '_abi_probe' if os == 'apple-darwin' else 'abi_probe'
    rust = folder / 'probe.o'
    cross = ['--sysroot', sysroot] if sysroot and target != host else []
    compile_file('rustc', '--target', target, *cross, '--edition=2024', '--crate-type=lib',
                 '--emit=obj', '--cfg', 'feature="runtime"', '-Dwarnings', '-Cpanic=abort',
                 '-Copt-level=2', here / 'probe.rs', '-o', rust)
    inspect(rust, arch, fmt, symbol, 'T')
    expected = layout(rust, os)
    clang = ['clang' if system() == 'Windows' else '/usr/bin/clang', '--target=' + target,
             '-ffreestanding', '-fno-stack-protector', '-I.', '-c']
    if os == 'apple-darwin':
        clang.append('-mmacosx-version-min=13.0')
    if os == 'unknown-linux-gnu':
        compile_file(*clang, here / 'start.S', '-o', folder / 'start.o')
    for language, standard in [('c', 'c17'), ('c++', 'c++20')]:
        client = folder / 'client.o'
        flags = [*clang, '-Wall', '-Wextra', '-Werror', '-O2', '-x', language, '-std=' + standard]
        compile_file(*flags, here / 'client.c', '-o', client)
        inspect(client, arch, fmt, symbol, 'U')
        if layout(client, os) != expected:
            raise SystemExit(f'Rust layout mismatch: {target} {standard}')
        if os != 'unknown-linux-gnu':
            lib = link_library(linker, target, standard, client, rust, destination)
            if target == host:
                run([sys.executable, '-I', '-c', 'import ctypes,sys; sys.exit(ctypes.CDLL(sys.argv[1]).exercise() != 73)',
                     lib.resolve()], check=True, timeout=10)
                print('EXECUTED', target, standard, 'Rust', 'layout=32', 'native', flush=True)
            else:
                print('LINKED', target, standard, 'Rust', 'layout=32', flush=True)
            continue
        binary = folder / 'exercise'
        compile_file(linker, '-flavor', 'gnu', '-static', '--gc-sections', '-z', 'noexecstack',
                     '-o', binary, folder / 'start.o', client, rust)
        inspect(binary, arch, fmt, symbol, 'T')
        emulator = [] if target == host else [f'/usr/bin/qemu-{arch}-static']
        status = run([*emulator, binary], cwd=folder, timeout=10).returncode
        if status != 73:
            raise SystemExit(f'ABI exercise failed: {target} {standard} status={status}')
        print('EXECUTED', target, standard, 'Rust', 'layout=32', 'qemu' if emulator else 'native', flush=True)


if __name__ == '__main__':
    parser = ArgumentParser(description='Check the Fabric wire boundary, not an RN host or an OS SDK.')
    parser.add_argument('--cross-sysroot', type=Path, help='optional matching rustc sysroot for non-host targets')
    parser.add_argument('--desktop-objects', action='store_true', help='also compile and link macOS and Windows probes')
    parser.add_argument('--desktop-libs', type=Path, help='save the linked desktop probes in a new directory')
    parser.add_argument('--native', action='store_true', help='build and execute only the current OS and CPU')
    args = parser.parse_args()
    cpu = {'arm64': 'aarch64', 'amd64': 'x86_64'}.get(machine().lower(), machine().lower())
    platform = {'Linux': 'unknown-linux-gnu', 'Darwin': 'apple-darwin', 'Windows': 'pc-windows-msvc'}.get(system())
    host = f'{cpu}-{platform}'
    if cpu not in ('x86_64', 'aarch64') or not platform or f'host: {host}' not in output('rustc', '-vV').splitlines():
        raise SystemExit('Expected matching x86_64 or ARM64 Python and Rust on Linux GNU, macOS or Windows MSVC')
    if args.native and (args.cross_sysroot or args.desktop_objects or args.desktop_libs):
        parser.error('--native does not accept cross-target options')
    if not args.native and system() != 'Linux':
        parser.error('Use --native outside Linux')
    tools = Path(output('rustc', '--print', 'sysroot')) / 'lib/rustlib' / host / 'bin'
    os.environ['PATH'] += os.pathsep + str(tools)
    lld = tools / ('rust-lld.exe' if system() == 'Windows' else 'rust-lld')
    platforms = [platform]
    cpus = [cpu] if args.native else ['x86_64', 'aarch64']
    if args.desktop_libs:
        args.desktop_libs.mkdir()
    if args.desktop_objects or args.desktop_libs:
        platforms.extend(['apple-darwin', 'pc-windows-msvc'])
    for platform in platforms:
        for cpu in cpus:
            with TemporaryDirectory(prefix='unikit-abi-') as tmp:
                check(Path(tmp), cpu, platform, args.cross_sysroot and args.cross_sysroot.resolve(), lld, args.desktop_libs)
