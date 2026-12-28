import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { metroConfig } from '../src/runtime.mjs';

const root = realpathSync(process.argv[2]);
const enabled = process.argv[3] === 'on';
const { metro, config } = await metroConfig({ root });
const { code } = await metro.runBuild(config, { entry: 'worklet.js', platform: 'ios', dev: true, minify: false });
assert.equal(/\.__workletHash\s*=/.test(code), enabled);
assert.equal(/\.__initData\s*=/.test(code), enabled);
