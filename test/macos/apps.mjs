import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {project} from '../../src/project.mjs';
import {bundleMacApp, compileHermes} from '../../src/macos.mjs';

const hermes = process.argv[4] === '--hermes';
if (process.platform !== 'darwin' || process.argv.length !== (hermes ? 5 : 4)) {
  throw new Error('Usage on macOS: node test/macos/apps.mjs PATH_TO_HELLOWORLD PATH_TO_RIDERAPP [--hermes]');
}
const host = resolve('.build/portable/mac-app-test');
const init = resolve('runtime/portable/init.js');
const bun = resolve('runtime/portable/bun.mjs');
const addon = resolve('.build/portable/bun-app-test.node');
for (const [index, name] of ['HelloWorld', 'RiderApp'].entries()) {
  const p = project(process.argv[index + 2]);
  if (p.app !== name) throw new Error(`Expected ${name}, found ${p.app}`);
  const dir = mkdtempSync(join(tmpdir(), 'unikit-original-'));
  const cwd = process.cwd();
  try {
    process.chdir(p.root);
    if (hermes) {
      const hbc = mkdtempSync(join(dir, 'hermes-'));
      const bytecode = compileHermes(hbc, await bundleMacApp(p, hbc, 'hermes'));
      for (const name of ['hermes-app-test', 'rustra-app-test']) {
        execFileSync(join(cwd, '.build/portable', name), [...bytecode, p.app], {stdio: 'inherit', timeout: 20000});
      }
    }
    const out = await bundleMacApp(p, dir);
    execFileSync(host, [init, out, p.app], {stdio: 'inherit', timeout: 20000});
    execFileSync('bun', [bun, addon, init, out, p.app], {stdio: 'inherit', timeout: 20000});
  } finally {
    process.chdir(cwd);
    rmSync(dir, {recursive: true, force: true});
  }
}
