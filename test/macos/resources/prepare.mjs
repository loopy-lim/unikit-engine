import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdirSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.platform !== 'darwin') throw new Error('Requires macOS');
const fixtures = fileURLToPath(new URL('.', import.meta.url));
const out = resolve('.build/resources');
const rn = join(out, 'rn');
const nsh = join(out, 'nsh');
const electron = join(out, 'electron');
const run = (cwd, cmd, ...args) => execFileSync(cmd, args, {cwd, stdio: 'inherit'});
const copy = (dir, ...names) => names.forEach(name => copyFileSync(join(fixtures, name), join(dir, name)));
const json = (dir, file, content) => writeFileSync(join(dir, file), JSON.stringify(content));
mkdirSync(out, {recursive: true});
run(out, 'swiftc', join(fixtures, 'window.swift'), '-o', 'window');
run(out, 'clang', '-O2', join(fixtures, 'usage.c'), '-o', 'usage');
for (const dir of [rn, nsh, electron]) mkdirSync(dir, {recursive: true});
for (const name of ['package.json', 'bun.lock']) copyFileSync(join('runtime/js', name), join(rn, name));
run(rn, 'bun', 'install', '--ignore-scripts', '--frozen-lockfile');
json(rn, 'app.json', {name: 'ResourceProbe'});
writeFileSync(join(rn, 'babel.config.js'), "module.exports = {presets: ['module:@react-native/babel-preset']};\n");
copy(rn, 'work.js', 'index.js', 'rustra.js', 'engine.js');
if (process.argv.includes('--default')) {
  for (const [name, args] of [['default', ['--engine', 'legacy', '--entry', 'engine.js']], ['default-bun', ['--engine', 'bun']]]) {
    run(rn, process.execPath, resolve('bin/unikit-engine.mjs'), 'build', '--output', join(out, name), ...args);
  }
  process.exit(0);
}
run(rn, process.execPath, resolve('bin/unikit-engine.mjs'), 'build', '--engine', 'bun', '--id', 'dev.unikit.resources.bun');
json(nsh, 'nsh.json', {name: 'ResourceProbe', id: 'dev.unikit.resources.nsh', version: '1.0.0', build: 1});
copy(nsh, 'work.js', 'App.tsx');
run(nsh, 'nsh', 'package', '--target', 'macos', '-o', 'dist');
json(electron, 'package.json', {name: 'unikit-resource-probe', private: true, dependencies: {electron: '45.8.2'}});
run(electron, 'npm', 'install', '--prefix', electron, '--no-fund', '--no-audit', '--ignore-scripts');
run(electron, process.execPath, 'node_modules/electron/install.js');
run(electron, '/usr/bin/ditto', 'node_modules/electron/dist/Electron.app', 'Electron.app');
const app = join(electron, 'Electron.app/Contents/Resources/app');
mkdirSync(app, {recursive: true});
json(app, 'package.json', {name: 'unikit-resource-probe', version: '1.0.0', main: 'main.cjs'});
copy(app, 'main.cjs', 'work.js', 'index.html');
