import {execFileSync} from 'node:child_process';
import {copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {json} from '../../src/project.mjs';
import {relocateMacHost, signMac} from '../../src/mac-runtime.mjs';

function notices(dir) {
  mkdirSync(dir);
  const prefix = execFileSync('brew', ['--prefix'], {encoding: 'utf8'}).trim();
  for (const [lib, file] of Object.entries({
    folly: 'LICENSE', fmt: 'LICENSE', glog: 'COPYING', gflags: 'COPYING.txt', libevent: 'LICENSE',
    'openssl@3': 'LICENSE.txt', libsodium: 'LICENSE', lz4: 'LICENSE', snappy: 'COPYING', zstd: 'LICENSE',
    xz: 'COPYING.0BSD', harfbuzz: 'COPYING',
  })) copyFileSync(join(prefix, 'opt', lib, file), join(dir, `${lib}.txt`));
  for (const lib of ['react-native', 'react']) {
    copyFileSync(`.build/portable-js/node_modules/${lib}/LICENSE`, join(dir, `${lib}.txt`));
  }
  copyFileSync('.build/hermes/LICENSE', join(dir, 'hermes.txt'));
  copyFileSync('.build/rustra/package/LICENSE', join(dir, 'rustra.txt'));
  copyFileSync('.build/skia/fast_float-8.0.0/LICENSE-BOOST', join(dir, 'boost-and-fast-float.txt'));
  copyFileSync('.build/skia/skia-binaries/LICENSE_SKIA', join(dir, 'skia.txt'));
}

if (process.platform !== 'darwin') throw new Error('Requires macOS');
const release = process.argv.includes('--release');
const identity = release ? process.env.UNIKIT_DEVELOPER_ID : undefined;
if (release && !identity?.startsWith('Developer ID Application: ')) throw new Error('Set UNIKIT_DEVELOPER_ID to a Developer ID Application identity');
const out = resolve('.build/macos', release ? 'release' : '.');
mkdirSync(out, {recursive: true});
const dir = mkdtempSync(join(out, 'pack-'));
try {
  const {name, version, bin, engines, repository} = json('package.json');
  const runtime = join(dir, 'prebuilt');
  mkdirSync(runtime);
  const metadata = relocateMacHost(resolve('.build/portable/rustra-host'), runtime, identity);
  metadata.engine = 'hermes-rustra';
  const compiler = join(runtime, 'hermesc');
  copyFileSync('.build/portable-js/node_modules/hermes-compiler/hermesc/osx-bin/hermesc', compiler);
  signMac(compiler, identity);
  writeFileSync(join(runtime, 'runtime.json'), JSON.stringify(metadata));
  notices(join(runtime, 'licenses'));
  for (const file of [...Object.values(bin), 'src', 'runtime/portable/init.js', 'docs/macos.md', 'docs/third-party.md', 'docs/licenses']) {
    cpSync(file, join(dir, file), {recursive: true});
  }
  if (release) {
    const libs = join(runtime, 'Frameworks');
    for (const path of [compiler, join(runtime, 'MacOS/rn-host'), ...readdirSync(libs).map(lib => join(libs, lib))]) {
      execFileSync('/usr/bin/codesign', ['--verify', '--strict', '-R', '=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists', path]);
    }
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', runtime, join(out, 'runtime.zip')]);
  }
  cpSync('runtime/portable/npm.md', join(dir, 'README.md'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name, version, private: !release, type: 'module', bin, engines, os: ['darwin'], cpu: [metadata.arch],
    description: `Run and package React Native apps on macOS ${metadata.minimum}+ (${metadata.arch}). No UniKit config file required.`,
    repository,
    license: 'UNLICENSED', publishConfig: {access: 'public', tag: 'alpha', registry: 'https://registry.npmjs.org/'},
  }, null, 2));
  const result = execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', out], {cwd: dir, encoding: 'utf8'});
  const [pack] = JSON.parse(result);
  console.log(`macOS ${metadata.minimum}+ ${metadata.arch}: ${join(out, pack.filename)}`);
} finally {
  rmSync(dir, {recursive: true, force: true});
}
