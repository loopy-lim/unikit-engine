import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const [target, output] = process.argv.slice(2);
if (!['ios', 'android'].includes(target) || !output) throw new Error('Usage: node test/rust/mobile.mjs ios|android PATH.app|PATH.apk');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'unikit-mobile-test-')));
try {
  for (const file of ['package.json', 'bun.lock']) copyFileSync(join('runtime/js', file), join(root, file));
  execFileSync('bun', ['install', '--ignore-scripts', '--frozen-lockfile'], {cwd: root});
  writeFileSync(join(root, 'app.json'), JSON.stringify({name: 'MobileCounter'}));
  writeFileSync(join(root, 'babel.config.js'), "module.exports = {presets: ['module:@react-native/babel-preset']};\n");
  copyFileSync('test/rust/mobile-app.js', join(root, 'index.js'));
  const clay = process.argv.includes('--clay');
  const id = process.argv.includes('--id') ? process.argv[process.argv.indexOf('--id') + 1] : clay ? 'dev.unikit.claycounter' : 'dev.unikit.mobilecounter';
  const flags = [root, '--platform', target, '--output', resolve(output), '--id', id];
  flags.push('--engine', clay ? 'clay' : 'rust');
  if (clay) flags.push('--standalone');
  for (const command of process.argv.includes('--install') ? ['package', 'run'] : ['package']) {
    execFileSync(process.execPath, ['bin/unikit-engine.mjs', command, ...flags], {stdio: 'inherit'});
  }
} finally {
  rmSync(root, {recursive: true, force: true});
}
