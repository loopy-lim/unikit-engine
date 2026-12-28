import {execFileSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const [dir, bridge] = process.argv.slice(2);
const {generateFrameCodecsCpp, generateFrameCodecsHpp} = await import(pathToFileURL(join(bridge, 'dist/cli/generate-cpp-output.js')));
const source = execFileSync(join(dir, 'target/release/schema'), {encoding: 'utf8'});
const schema = JSON.parse(source);
writeFileSync(join(dir, 'unikit-generated-codecs.hpp'), generateFrameCodecsHpp(schema));
writeFileSync(join(dir, 'unikit-generated-codecs.cpp'), generateFrameCodecsCpp(schema, source));
