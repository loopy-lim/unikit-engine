import {copyFileSync, realpathSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {metroConfig} from '../../src/runtime.mjs';

const root = realpathSync(process.argv[2]);
copyFileSync(new URL('index.js', import.meta.url), join(root, 'index.js'));
writeFileSync(join(root, 'babel.config.js'), "module.exports = {presets: ['module:@react-native/babel-preset']};\n");
const {metro, config} = await metroConfig({root});
await metro.runBuild(config, {
  entry: 'index.js', platform: 'ios', dev: false, minify: false, out: join(root, 'app.bundle.js'),
});
