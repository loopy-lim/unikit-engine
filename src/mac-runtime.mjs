import {execFileSync} from 'node:child_process';
import {chmodSync, constants, copyFileSync, mkdirSync, realpathSync} from 'node:fs';
import {basename, dirname, join} from 'node:path';

export function signMac(path, identity) {
  const options = identity ? ['--timestamp', '--options', 'runtime'] : ['--timestamp=none'];
  execFileSync('/usr/bin/codesign', ['--force', '--sign', identity ?? '-', ...options, path], {stdio: 'pipe'});
}

export function relocateMacHost(host, contents, identity, addons = {}) {
  const libs = join(contents, 'Frameworks');
  mkdirSync(libs);
  mkdirSync(join(contents, 'MacOS'));
  const files = new Map([['rn-host', host], ...Object.entries(addons)]);
  let minimum = '14.0';
  for (const [name, source] of files) {
    const executable = name === 'rn-host';
    const dest = join(executable ? join(contents, 'MacOS') : libs, name);
    copyFileSync(source, dest, constants.COPYFILE_EXCL);
    chmodSync(dest, 0o755);
    const commands = execFileSync('/usr/bin/otool', ['-l', source], {encoding: 'utf8'});
    for (const [, version] of commands.matchAll(/\b(?:minos|version_min) (\d+(?:\.\d+)+)/g)) {
      if (version.localeCompare(minimum, 'en', {numeric: true}) > 0) minimum = version;
    }
    const changes = executable || name.endsWith('.node') ? [] : ['-id', `@loader_path/${name}`];
    for (const [, dep] of commands.matchAll(/cmd LC_(?:LOAD|LOAD_WEAK|REEXPORT)_DYLIB\s+cmdsize \d+\s+name (.+) \(offset /g)) {
      if (dep.startsWith('/usr/lib/') || dep.startsWith('/System/Library/')) continue;
      const path = dep.replace(/^@loader_path\//, `${dirname(source)}/`);
      if (!path.startsWith('/') || !path.endsWith('.dylib')) throw new Error(`Unsupported library: ${dep}`);
      const lib = basename(path);
      if (files.has(lib) && realpathSync(files.get(lib)) !== realpathSync(path)) throw new Error(`Ambiguous library: ${lib}`);
      files.set(lib, path);
      const target = executable ? `@executable_path/../Frameworks/${lib}` : `@loader_path/${lib}`;
      if (dep !== target) changes.push('-change', dep, target);
    }
    if (changes.length) execFileSync('/usr/bin/install_name_tool', [...changes, dest], {stdio: 'pipe'});
    signMac(dest, identity);
  }
  return {minimum, arch: process.arch};
}
