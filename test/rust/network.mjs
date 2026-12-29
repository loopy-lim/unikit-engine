import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {project} from '../../src/project.mjs';
import {bundlePortableApp} from '../../src/portable-bundle.mjs';
import {createSurface, rustHost} from '../../src/rust.mjs';

const p = project(process.argv[2]);
process.chdir(p.root);
const file = await bundlePortableApp(p, p.root);
const surface = createSurface(p.app, readFileSync(file, 'utf8'), message => {
  if (message.type === 'commit') queueMicrotask(() => surface.receive({type: 'layout', revision: message.revision, boxes: []}));
}, undefined, {network: rustHost('unikit-network'), assets: join(p.root, 'assets')});
try {
  surface.receive({type: 'size', width: 400, height: 600, scale: 1});
  for await (const message of process.stdin) {
    if (message.toString().trim() === 'close') break;
  }
} finally {
  await surface.close();
}
