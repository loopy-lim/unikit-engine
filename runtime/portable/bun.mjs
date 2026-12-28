import {launch} from './bun-worker.mjs';

const [addon, init, bundle, app, ...modules] = process.argv.slice(2);
process.exitCode = await launch({addon, init, bundle, app, modules, storage: process.env.FB_STORAGE_PATH ?? ''});
