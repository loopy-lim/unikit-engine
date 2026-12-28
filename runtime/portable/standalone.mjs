import {isMainThread} from 'node:worker_threads';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {launch} from './bun-worker.mjs';
import {supportDirectory, updates} from '../../src/updates.mjs';

if (isMainThread) {
  const contents = dirname(dirname(process.execPath));
  const resources = join(contents, 'Resources');
  const config = JSON.parse(readFileSync(join(resources, 'unikit.json'), 'utf8'));
  const storage = join(supportDirectory(config.id), 'storage.sqlite');
  let update;
  if (config.publicKey) {
    try { update = updates(config).select(); }
    catch (error) { console.error('Rejected JS update:', error.message); }
  }
  if (update) console.log(`UniKit: JS update ${update.version}${update.confirm ? ' (trial)' : ''}`);
  const modules = config.modules.map((name, index) => {
    if (name !== `module-${index}.node`) throw new Error('Invalid packaged module');
    return join(contents, 'Frameworks', name);
  });
  process.exitCode = await launch({
    addon: join(contents, 'Frameworks', 'unikit_bun.node'), modules, storage, app: config.app, aot: config.aot,
    init: join(resources, 'init.js'), bundle: join(resources, 'app.bundle.js'), update: update?.bundle,
  });
  if (!process.exitCode) update?.confirm?.();
}
