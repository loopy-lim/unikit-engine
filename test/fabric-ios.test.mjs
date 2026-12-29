import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {IOS_CLAY_ARCH, IOS_CLAY_LIBRARY, IOS_RUST_TARGET, stageIOSClaySDK} from '../src/clay-ios.mjs';
import {buildFabricIOS, installIOSRenderer} from '../src/fabric-ios.mjs';
import {checkFabricApp, stageProject} from '../src/fabric-mobile.mjs';
import {project} from '../src/project.mjs';

const podfile = `target 'Tools' do
end
target 'HelloWorld' do
  config = use_native_modules!
  use_react_native!(:path => config[:reactNativePath])
end
`;

function fixture(t) {
  const work = mkdtempSync(join(tmpdir(), 'fabric-ios-test-'));
  t.after(() => rmSync(work, {recursive: true, force: true}));
  const source = join(work, 'source'), root = join(work, 'stage');
  mkdirSync(join(source, 'ios/HelloWorld.xcodeproj'), {recursive: true});
  mkdirSync(join(source, 'node_modules/react-native'), {recursive: true});
  writeFileSync(join(source, 'ios/Podfile'), podfile);
  writeFileSync(join(source, 'ios/.xcode.env'), 'export ENTRY_FILE=app.ios.js\n');
  writeFileSync(join(source, 'app.ios.js'), 'AppRegistry.registerComponent("HelloWorld", () => App);');
  writeFileSync(join(source, 'package.json'), '{"name":"HelloWorld"}');
  writeFileSync(join(source, 'node_modules/react-native/package.json'), '{"version":"0.89.1"}');
  stageProject(source, root, 'ios');
  return {work, source, root};
}

test('iOS staging injects only the matching app target and leaves entry selection to Xcode', t => {
  const {source, root, work} = fixture(t);
  const config = {nativeBuild: true, platform: ['ios']};
  assert.equal(project(source, config).entry, null);
  assert.equal(project(source, {...config, entry: 'app.ios.js'}).entry, 'app.ios.js');
  const library = join(work, 'lib.a');
  writeFileSync(library, 'staticlib');
  const {ios, scheme} = installIOSRenderer(root, library);
  assert.equal(scheme, 'HelloWorld');
  assert.equal(readFileSync(join(ios, 'Podfile'), 'utf8'), podfile.replace("target 'HelloWorld' do", "target 'HelloWorld' do\n  pod 'UniKitClay', :path => './UniKitClay'"));
  assert.equal(readFileSync(join(source, 'ios/Podfile'), 'utf8'), podfile);
  assert.equal(readFileSync(join(ios, '.xcode.env'), 'utf8'), 'export ENTRY_FILE=app.ios.js\n');
  assert.ok(!existsSync(join(source, 'ios/UniKitClay')));
  assert.ok(existsSync(join(ios, 'UniKitClay/Sources/UniKitClayMountHook.mm')));
  assert.match(readFileSync(join(ios, 'UniKitClay/UniKitClay.podspec'), 'utf8'), /libunikit_ios_host\.a/);
  assert.throws(() => installIOSRenderer(root, library), /unmodified RN application target/);
});

test('unknown or ambiguous native targets do not receive a renderer', t => {
  const {root} = fixture(t);
  const file = join(root, 'ios/Podfile');
  for (const text of [podfile.replace('HelloWorld', 'Other'), podfile + podfile, podfile.replace('use_react_native!', 'other!')]) {
    writeFileSync(file, text);
    assert.throws(() => installIOSRenderer(root, 'missing'), /unmodified RN application target/);
    assert.equal(readFileSync(file, 'utf8'), text);
    assert.ok(!existsSync(join(root, 'ios/UniKitClay')));
  }
  mkdirSync(join(root, 'ios/Other.xcodeproj'));
  assert.throws(() => installIOSRenderer(root, 'missing'), /Expected one .xcodeproj/);
});

function tools(work) {
  const bin = join(work, 'bin'), calls = join(work, 'calls');
  mkdirSync(bin);
  const script = (name, code) => writeFileSync(join(bin, name), `#!/bin/bash\nset -e\necho "${name} $*" >> "$CALLS"\n${code}\n`, {mode: 0o755});
  script('cargo', `dir="$CARGO_TARGET_DIR/${IOS_RUST_TARGET}/release"
mkdir -p "$dir"
echo renderer > "$dir/libunikit_ios_host.a"`);
  script('pod', 'mkdir HelloWorld.xcworkspace');
  script('bundle', 'exit 42');
  script('xcodebuild', `id=dev.example.original
while (( $# )); do
  case $1 in
    -derivedDataPath) dd=$2;;
  esac
  shift
done
app="$dd/Build/Products/Release-iphonesimulator/HelloWorld.app"
mkdir -p "$app/Frameworks/hermes.framework"
echo hermes > "$app/Frameworks/hermes.framework/hermes"
echo bundle > "$app/main.jsbundle"
echo UniKitClayMountHook > "$app/HelloWorld"
printf '<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>%s</string><key>CFBundleExecutable</key><string>HelloWorld</string></dict></plist>' "$id" > "$app/Info.plist"`);
  script('plutil', `node -e 'const fs = require("node:fs"); const [id, file] = process.argv.slice(1); fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("dev.example.original", id))' "$4" "$5"`);
  script('codesign', 'test "$SIGN_FAIL" != 1');
  return {env: {...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: calls, UNIKIT_IOS_TARGET_DIR: join(work, 'cargo')}, calls};
}

function sdkFixture(work) {
  const native = join(work, 'native'), dir = join(work, 'sdk');
  mkdirSync(join(native, 'include'), {recursive: true});
  const bytes = Buffer.alloc(56);
  for (const [offset, value] of [[0, 0xfeedfacf], [4, IOS_CLAY_ARCH === 'x86_64' ? 0x01000007 : 0x0100000c], [12, 6], [16, 1], [20, 24], [32, 0x32], [36, 24], [40, 7]]) {
    bytes.writeUInt32LE(value, offset);
  }
  writeFileSync(join(native, IOS_CLAY_LIBRARY), bytes);
  writeFileSync(join(native, 'icudtl.dat'), 'icu');
  stageIOSClaySDK(native, {dir, verify: () => {}});
  return dir;
}

for (const override of [true, false]) test(`simulated iOS toolchain packages the RN app, override=${override}`, {skip: process.platform === 'win32'}, t => {
  const {work, root, source} = fixture(t);
  const {env, calls} = tools(work);
  const output = join(work, 'Result.app');
  const options = override ? {entry: 'app.ios.js', id: 'dev.unikit.override'} : {entry: null};
  buildFabricIOS({root, output, sdk: sdkFixture(work), env, ...options});
  const seen = readFileSync(calls, 'utf8').trim().split('\n');
  assert.ok(seen[0].endsWith(`--target ${IOS_RUST_TARGET} --no-default-features --features renderer`));
  assert.ok(seen[2].includes(`ARCHS=${IOS_CLAY_ARCH}`));
  assert.equal(seen[1], 'pod install');
  assert.match(seen[2], /HelloWorld.xcworkspace -scheme HelloWorld -configuration Release -sdk iphonesimulator/);
  assert.equal(seen[2].includes('ENTRY_FILE=app.ios.js'), override);
  assert.ok(!seen[2].includes('PRODUCT_BUNDLE_IDENTIFIER='));
  if (override) assert.match(seen.splice(3, 1)[0], /^plutil -replace CFBundleIdentifier -string dev.unikit.override .*HelloWorld.app\/Info.plist$/);
  assert.match(seen[3], /codesign --force --sign - .*Frameworks\/libLynxClayWindowless.dylib$/);
  assert.match(seen[4], /codesign --verify --strict .*dylib$/);
  assert.match(seen[5], /codesign --force --sign - .*HelloWorld.app$/);
  assert.match(seen[6], /codesign --verify --strict --deep .*HelloWorld.app$/);
  assert.equal(readFileSync(join(output, 'Frameworks/hermes.framework/hermes'), 'utf8'), 'hermes\n');
  assert.equal(readFileSync(join(output, 'clay/icudtl.dat'), 'utf8'), 'icu');
  assert.equal(checkFabricApp('ios', output).id, options.id ?? 'dev.example.original');
  assert.equal(readFileSync(join(source, 'ios/Podfile'), 'utf8'), podfile);
  assert.throws(() => checkFabricApp('ios', output, 'wrong.id'), /ID mismatch/);
  writeFileSync(join(output, 'HelloWorld'), 'native only');
  assert.throws(() => checkFabricApp('ios', output), /Missing linked/);
  rmSync(join(output, 'clay/fabric.json'));
  assert.throws(() => checkFabricApp('ios', output), /Expected a bundled/);
});

for (const failure of ['bundle', 'sign']) test(`iOS ${failure} failure does not publish an app or retry another toolchain`, {skip: process.platform === 'win32'}, t => {
  const {work, root} = fixture(t);
  const {env, calls} = tools(work);
  const output = join(work, 'Result.app');
  if (failure === 'bundle') writeFileSync(join(root, 'Gemfile'), '');
  else env.SIGN_FAIL = '1';
  assert.throws(() => buildFabricIOS({root, output, env, sdk: sdkFixture(work)}), /Command failed/);
  if (failure === 'bundle') assert.doesNotMatch(readFileSync(calls, 'utf8'), /^pod install|xcodebuild/m);
  assert.ok(!existsSync(output));
});
