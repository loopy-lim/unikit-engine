import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {claySDK, CLAY_DIR} from '../../src/clay-sdk.mjs';
import {rustHost} from '../../src/rust.mjs';

const dir = process.argv[2] ?? CLAY_DIR;
const {library, icu} = claySDK(dir);
const env = {...process.env, UNIKIT_CLAY_TRACE: '1', UNIKIT_CLAY_LIBRARY: library, UNIKIT_CLAY_ICU: icu};
function check(result) {
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  assert.doesNotMatch(result.stderr, /destroyed thread host|Maybe leaked|unknown task/i);
}
for (const input of ['', JSON.stringify({type: 'commit', revision: 1, tree: []}) + '\n']) {
  const result = spawnSync(rustHost('unikit-clay'), ['Teardown', '', '--hidden'], {input, env, encoding: 'utf8', timeout: 15000});
  check(result);
  assert.match(result.stdout, /"type":"size"/);
}
check(spawnSync(process.execPath, [fileURLToPath(new URL('./editor.mjs', import.meta.url)), dir], {env, encoding: 'utf8', timeout: 22000}));
console.log('Clay: empty, pending and active editor view shutdown passed');
