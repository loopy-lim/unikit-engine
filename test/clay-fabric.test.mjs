import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {test} from 'node:test';
import {fabricProject, installAndroidRenderer, stageProject} from '../src/fabric-mobile.mjs';
import {project} from '../src/project.mjs';

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'fabric-build-'));
  t.after(() => rmSync(base, {recursive: true, force: true}));
  const source = join(base, 'source'), stage = join(base, 'staged');
  function put(path, text = '') {
    mkdirSync(dirname(join(source, path)), {recursive: true});
    writeFileSync(join(source, path), text);
  }
  put('package.json', '{"name":"Demo"}');
  put('index.js', 'AppRegistry.registerComponent("Demo", () => App);');
  for (const [name, version] of [['react', '19.3.0'], ['react-native', '0.89.1'], ['metro', '0.88.2'], ['@react-native/metro-config', '0.89.1']]) {
    put(`node_modules/${name}/package.json`, JSON.stringify({name, version}));
  }
  put('node_modules/react-native/setup-env.js');
  return {source, stage, put};
}

for (const kotlin of [true, false]) test(`stage ${kotlin ? 'Kotlin' : 'Java'} ReactActivity without modifying the original host or dependencies`, t => {
  const {source, stage, put} = fixture(t);
  const activity = `android/app/src/main/java/dev/sample/MainActivity.${kotlin ? 'kt' : 'java'}`;
  const code = kotlin ? 'class MainActivity : ReactActivity() { override fun getMainComponentName() = "Demo" }' :
    'public class MainActivity extends ReactActivity { protected String getMainComponentName() { return "Demo"; } }';
  const gradle = `android/app/build.gradle${kotlin ? '.kts' : ''}`;
  put(activity, code);
  put(gradle, 'react { autolinkLibrariesWithApp() }');
  put('android/settings.gradle');
  put('android/app/build/outputs/apk/stale.apk');
  put('node_modules/lib/android/src/Module.kt', 'native code');
  put('node_modules/lib/android/build/generated/stale.java');
  put('ios/Podfile');
  assert.equal(fabricProject(source, 'android').runtime, 'react-native');
  assert.equal(fabricProject(source, 'ios').autolinking, 'cocoapods');
  stageProject(source, stage, 'android');
  const main = installAndroidRenderer(stage);
  assert.ok(!existsSync(join(stage, 'ios')));
  assert.ok(!existsSync(join(stage, 'android/app/build')));
  assert.ok(!existsSync(join(stage, 'node_modules/lib/android/build')));
  assert.equal(readFileSync(join(source, activity), 'utf8'), code);
  assert.match(readFileSync(join(stage, activity), 'utf8'), /ClayRoot.wrap\(view\).*\n.*getMainComponentName/s);
  assert.match(readFileSync(join(stage, gradle), 'utf8'), /autolinkLibrariesWithApp[\s\S]+unikit-renderer\.gradle/);
  assert.ok(existsSync(join(main, 'java/dev/unikit/host/ClayRoot.java')));
  assert.ok(!existsSync(join(main, 'java/dev/unikit/host/Host.java')));
  writeFileSync(join(stage, 'node_modules/lib/android/src/Module.kt'), 'generated');
  assert.equal(readFileSync(join(source, 'node_modules/lib/android/src/Module.kt'), 'utf8'), 'native code');
  assert.throws(() => installAndroidRenderer(stage), /custom activity/);
});

test('native Android builds keep the project Gradle entry and dependency versions unless --entry overrides it', t => {
  const {source, put} = fixture(t);
  rmSync(join(source, 'index.js'));
  put('node_modules/metro/package.json', '{"version":"0.88.3"}');
  put('custom.ts');
  put('android/app/build.gradle', 'react { entryFile = file("../../custom.ts") }');
  const config = {nativeBuild: true, platform: ['android']};
  assert.equal(project(source, config).entry, null);
  assert.equal(project(source, {...config, entry: 'custom.ts'}).entry, 'custom.ts');
  assert.throws(() => project(source, {...config, entry: 'missing.js'}), /Missing entry/);
  assert.throws(() => project(source, {entry: 'custom.ts'}), /metro: expected/);
  put('node_modules/react-native/package.json', '{"version":"0.88.0"}');
  assert.throws(() => project(source, config), /react-native: expected/);
});

test('external links cannot redirect native build edits into the source tree', {skip: process.platform === 'win32'}, t => {
  const {source, stage} = fixture(t);
  symlinkSync(join(source, 'index.js'), join(source, 'redirect'));
  assert.throws(() => stageProject(source, stage, 'ios'), /symlink/);
  assert.throws(() => stageProject(source, join(source, 'out'), 'android'), /outside/);
});

test('mobile Clay rejects missing native projects before SDK bootstrap; comparison mode is explicit', t => {
  const {source} = fixture(t);
  const cli = (...args) => spawnSync(process.execPath, ['bin/unikit-engine.mjs', 'build', source, '--engine', 'clay', ...args], {encoding: 'utf8'});
  const android = cli('--platform', 'android');
  assert.equal(android.status, 1);
  assert.match(android.stderr, /Missing native React Native project.*--standalone/);
  assert.doesNotMatch(android.stderr, /preparing|cargo|gradlew/);
  assert.match(cli('--standalone', '--platform', 'linux').stderr, /--standalone requires mobile Clay/);
});
