import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {project} from '../../src/project.mjs';
import {metroConfig} from '../../src/runtime.mjs';
import {bundleMacApp, compileHermes} from '../../src/macos.mjs';

if (process.platform !== 'darwin') throw new Error('Requires macOS');
const pacing = process.argv[2] === '--benchmark-pacing';
if (pacing && !process.argv[3]) throw new Error('Expected a baseline folder with rustra-app-test and init.hbc');
const rustra = pacing || process.argv[2] === '--benchmark-default';
const hermesBenchmark = rustra || process.argv[2] === '--benchmark-hermes';
const bunBenchmark = hermesBenchmark || process.argv[2] === '--benchmark-bun';
const benchmark = bunBenchmark || process.argv[2] === '--benchmark';
const root = mkdtempSync(join(tmpdir(), 'unikit-fabric-'));
try {
  for (const file of ['package.json', 'bun.lock']) copyFileSync(`runtime/js/${file}`, join(root, file));
  execFileSync('bun', ['install', '--ignore-scripts', '--frozen-lockfile'], {cwd: root, stdio: 'inherit'});
  writeFileSync(join(root, 'babel.config.js'), "module.exports = {presets: ['module:@react-native/babel-preset']};\n");
  copyFileSync(`test/macos/${benchmark ? 'motion' : 'nested'}.js`, join(root, 'index.js'));
  writeFileSync(join(root, 'app.json'), JSON.stringify({name: benchmark ? 'Motion' : 'Nested'}));
  const p = project(root);
  const cli = resolve('bin/unikit-engine.mjs');
  const doctor = JSON.parse(execFileSync(process.execPath, [cli, 'doctor', root, '--engine', 'jsc'], {encoding: 'utf8'}));
  assert.equal(doctor.host, resolve('.build/portable/rn-host'));
  assert.equal(doctor.app, p.app);
  const {metro, config} = await metroConfig(p);
  const out = join(root, 'app.bundle.js');
  await metro.runBuild(config, {entry: p.entry, platform: 'ios', dev: false, minify: false, out});
  const args = [resolve('runtime/portable/init.js'), out];
  const options = {cwd: root, stdio: 'inherit', timeout: 20000};
  if (bunBenchmark) {
    const compareDefault = rustra && process.argv[3];
    let bytecode, previous;
    if (hermesBenchmark) {
      const dir = mkdtempSync(join(root, 'hermes-'));
      bytecode = compileHermes(dir, await bundleMacApp(p, dir, 'hermes'));
      if (pacing) previous = [resolve(compareDefault, 'init.hbc'), bytecode[1]];
      else if (compareDefault) previous = compileHermes(root, out);
    }
    const modes = compareDefault ? ['rustra-baseline', 'rustra'] :
      hermesBenchmark ? ['partial', rustra ? 'rustra' : 'hermes'] : process.argv[3] ? ['baseline', 'full', 'partial'] : ['full', 'partial'];
    const rounds = pacing ? 16 : compareDefault ? 10 : 5;
    for (let i = 0; i < rounds; ++i) {
      for (const mode of compareDefault && i % 2 === 0 ? [...modes].reverse() : modes) {
        console.log(`round=${i + 1} variant=${mode}`);
        if (mode === 'hermes' || mode === 'rustra' || mode === 'rustra-baseline') {
          const host = mode === 'rustra-baseline' ? resolve(process.argv[3], 'rustra-app-test') : resolve(`.build/portable/${mode}-app-test`);
          const files = mode === 'rustra-baseline' ? previous : bytecode;
          execFileSync(host, [...files, p.app], {...options,
            env: {...process.env, UNIKIT_TEST_RENDER: 'full'}});
          continue;
        }
        const baseline = mode === 'baseline';
        const runner = resolve(baseline ? process.argv[3] : 'runtime/portable', 'bun.mjs');
        const addon = resolve(baseline ? process.argv[3] : '.build/portable', 'bun-app-test.node');
        const init = baseline && existsSync(resolve(process.argv[3], 'init.js')) ? resolve(process.argv[3], 'init.js') : args[0];
        execFileSync('bun', [runner, addon, init, out, p.app], {...options,
          env: {...process.env, UNIKIT_TEST_RENDER: baseline ? 'partial' : mode}});
      }
    }
  } else if (benchmark) {
    for (let i = 0; i < 5; ++i) execFileSync(doctor.host, [...args, p.app, '--benchmark'], options);
  } else {
    execFileSync(resolve('.build/portable/fabric-test'), args, options);
    copyFileSync('test/macos/animation.js', join(root, 'animation.js'));
    const motion = join(root, 'animation.bundle.js');
    await metro.runBuild(config, {entry: 'animation.js', platform: 'ios', dev: false, minify: false, out: motion});
    execFileSync('bun', [resolve('runtime/portable/bun.mjs'), resolve('.build/portable/bun-app-test.node'),
      args[0], motion, 'AnimationCheck'], {cwd: root, stdio: 'inherit', timeout: 15000});
    writeFileSync(join(root, 'failure.js'), 'throw new Error("expected entry failure");\n');
    const failed = spawnSync(process.execPath, [cli, 'dev', root, '--entry', 'failure.js'], {encoding: 'utf8', timeout: 20000});
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stderr, /expected entry failure/);
    assert.doesNotMatch(failed.stderr, /terminated by/);
    console.log('CLI_ENTRY_ERROR OK');
  }
} finally {
  rmSync(root, {recursive: true, force: true});
}
