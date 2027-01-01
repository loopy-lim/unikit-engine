import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {launchRust} from './rust.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const {app, id, engine, viewport, swiftModules, swiftRunner} = JSON.parse(readFileSync(join(root, 'runtime.json'), 'utf8'));
if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(id)) throw new Error('Invalid packaged application ID');
const base = isAbsolute(process.env.XDG_DATA_HOME || '') ? process.env.XDG_DATA_HOME : join(homedir(), '.local/share');
if (engine !== undefined && engine !== 'clay') throw new Error('Invalid packaged rendering engine');
const swiftProps = Array.isArray(swiftModules) && swiftModules.length && typeof swiftRunner === 'string'
  ? {
      swiftRunner: join(root, 'swift-modules', swiftRunner),
      swiftDylibs: swiftModules.map(name => join(root, 'swift-modules', name)),
    }
  : {};
await launchRust({app, root, engine, viewport, ...swiftProps, data: join(base, 'unikit-desktop', id)}, root, root);
