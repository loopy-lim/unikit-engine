import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {fabricProject, installAndroidRenderer, stageProject} from '../src/fabric-mobile.mjs';
import {project} from '../src/project.mjs';

test('Fabric draws mounted text and views without asking Clay for measurements or input', () => {
  const {page, output, update, text, view} = renderer();
  update(1, [text('한글', {'text-maxline': '1'}), view]);
  const label = page.children[0];
  assert.equal(label['text-maxline'], '1');
  update(2, [text('변경', {})]);
  assert.equal(page.children.length, 1);
  assert.equal(label, page.children[0]);
  assert.equal(label['text-maxline'], null);
  assert.deepEqual(label.children, [{text: '변경'}]);
  update(3, [view]);
  assert.equal(page.children[0].style, 'left:10px;');
  update(4, []);
  assert.deepEqual(page.children, []);
  assert.deepEqual(output, [1, 2, 3, 4].flatMap(revision => ['flush', {type: 'layout', revision}]));
});

test('Desktop Clay preserves untouched slots, updates nested text and removes hidden siblings', () => {
  const {page, output, update, text, view} = renderer();
  update(null, [view, {...view, children: [text('before', {}), view]}, view]);
  const [first, parent] = page.children;
  update(null, [null, [text('after', {})]]);
  assert.equal(page.children.length, 2);
  assert.equal(page.children[0], first);
  assert.equal(page.children[1], parent);
  assert.equal(parent.children.length, 1);
  assert.deepEqual(parent.children[0].children, [{text: 'after'}]);
  update(null, [null, []]);
  assert.deepEqual(parent.children, []);
  assert.deepEqual(output, ['flush', 'flush', 'flush']);
});

function renderer() {
  const source = readFileSync(new URL('../runtime/rust/clay/src/fabric.lynxml', import.meta.url), 'utf8');
  const page = {children: []}, handlers = {}, output = [];
  runInNewContext(source.split('<script thread="main">')[1].split('</script>')[0], {
    lynx: {
      module: () => ({invoke: (_, json) => output.push(JSON.parse(json))}),
      getEngine: () => ({addEventListener: (name, callback) => { handlers[name] = callback; }}),
    },
    __CreatePage: () => page, __GetElementUniqueID: () => 1,
    __CreateElement: kind => ({kind, children: []}), __CreateRawText: text => ({text}),
    __SetInlineStyles(el, style) { el.style = style; },
    __SetAttribute(el, name, value) { el[name] = value; },
    __AppendElement(parent, el) { parent.children.push(el); },
    __RemoveElement(parent, el) { parent.children.splice(parent.children.indexOf(el), 1); },
    __InsertElementBefore(parent, el, before) { parent.children.splice(parent.children.indexOf(before), 0, el); },
    __FlushElementTree() { output.push('flush'); },
  });
  const text = (value, attrs) => ({kind: 'text', style: 'color:red;', attrs,
    children: [{kind: 'raw-text', attrs: {text: value}, children: []}]});
  const view = {kind: 'view', attrs: {}, style: 'left:10px;', children: []};
  const update = (revision, tree) => handlers[revision === 1 ? '__RenderPage' : '__UpdatePage']({data: [{type: 'commit', revision, tree}]});
  return {page, output, update, text, view};
}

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

test('mobile Clay is rejected before SDK bootstrap, including standalone builds', t => {
  const {source} = fixture(t);
  const cli = (...args) => spawnSync(process.execPath, ['bin/unikit-engine.mjs', 'build', source, '--engine', 'clay', ...args], {encoding: 'utf8'});
  const android = cli('--platform', 'android');
  assert.equal(android.status, 1);
  assert.match(android.stderr, /desktop-only/);
  assert.match(cli('--standalone', '--platform', 'ios').stderr, /desktop-only/);
  assert.doesNotMatch(android.stderr, /preparing|cargo|gradlew/);
  assert.match(cli('--standalone', '--platform', 'windows').stderr, /--standalone requires Linux Clay/);
});
