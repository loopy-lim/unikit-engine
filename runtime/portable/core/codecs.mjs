import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const [dir, bridge] = process.argv.slice(2);
const {generateFrameCodecsCpp, generateFrameCodecsHpp} = await import(pathToFileURL(join(bridge, 'dist/cli/generate-cpp-output.js')));
const source = execFileSync(join(dir, 'target/release/schema'), {encoding: 'utf8'});
const schema = JSON.parse(source);
for (const [ext, content] of [['hpp', generateFrameCodecsHpp(schema)], ['cpp', generateFrameCodecsCpp(schema, source)]]) {
  const path = join(dir, `unikit-generated-codecs.${ext}`);
  if (!existsSync(path) || readFileSync(path, 'utf8') !== content) writeFileSync(path, content);
}
