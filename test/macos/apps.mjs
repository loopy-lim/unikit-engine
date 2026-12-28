import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {project} from '../../src/project.mjs';
import {bundleMacApp} from '../../src/macos.mjs';

if (process.platform !== 'darwin' || process.argv.length !== 4) {
  throw new Error('Usage on macOS: node test/macos/apps.mjs PATH_TO_HELLOWORLD PATH_TO_RIDERAPP');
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
    const out = await bundleMacApp(p, dir);
    execFileSync(host, [init, out, p.app], {stdio: 'inherit', timeout: 20000});
    execFileSync('bun', [bun, addon, init, out, p.app], {stdio: 'inherit', timeout: 20000});
  } finally {
    process.chdir(cwd);
    rmSync(dir, {recursive: true, force: true});
  }
}
