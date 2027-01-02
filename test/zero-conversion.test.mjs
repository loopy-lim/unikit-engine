import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { bundlePortableApp } from '../src/portable-bundle.mjs';
import { formatCompatibilityReport, inspectCompatibility, shellQuote } from '../src/check.mjs';
import { nativePackages } from '../src/native-packages.mjs';
import { project, readProjectConfig, resolveAppName } from '../src/project.mjs';
import { createSurface } from '../src/rust.mjs';
import { builtinRustraCatalog, generateRustraCrate, rustraPlugins } from '../src/rustra-plugins.mjs';
import { mergeViewportOptions, resolveViewport } from '../src/viewport.mjs';

const cli = fileURLToPath(new URL('../bin/unikit-engine.mjs', import.meta.url));
const init = readFileSync(new URL('../runtime/portable/init.js', import.meta.url), 'utf8');
const rnJsRoot = fileURLToPath(new URL('../.build/js/node_modules/react-native', import.meta.url));

function makeApp(t, { pkg = {}, appJson, unikitJson, entry = 'index.js', deps = {} } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'unikit-zero-conv-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (rel, content) => {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  };
  const baseDeps = {
    react: '19.3.0',
    'react-native': '0.89.1',
    metro: '0.88.2',
    '@react-native/metro-config': '0.89.1',
    ...deps,
  };
  const installedDeps = {};
  for (const [name, spec] of Object.entries(baseDeps)) {
    if (spec === null) continue;
    const info = typeof spec === 'string' ? { version: spec } : spec;
    installedDeps[name] = info.version ?? '*';
    put(`node_modules/${name}/package.json`, { name, ...info });
    if (name === 'react-native') put('node_modules/react-native/setup-env.js', '');
  }
  put('package.json', { name: 'demo-app', version: '1.0.0', dependencies: installedDeps, ...pkg });
  if (appJson !== undefined) put('app.json', appJson);
  if (unikitJson !== undefined) put('unikit.json', unikitJson);
  if (entry) put(entry, 'export default {};');
  return { root, put };
}

test('resolveAppName supports Expo app.json#expo.name while preserving top-level name priority', t => {
  const { root, put } = makeApp(t, { appJson: { expo: { name: 'ExpoMobileApp', slug: 'expo-mobile' } } });
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(resolveAppName(root, pkg), 'ExpoMobileApp');

  put('app.json', { name: 'BareName', expo: { name: 'ExpoMobileApp' } });
  assert.equal(resolveAppName(root, pkg), 'BareName');
  assert.equal(resolveAppName(root, pkg, { app: 'ExplicitFlag' }), 'ExplicitFlag');
});

test('optional project config supplies safe defaults, lets CLI override, and rejects plugin execution keys', t => {
  const { root, put } = makeApp(t, {
    unikitJson: { profile: 'ios-phone', safeArea: 'iphone', app: 'ConfigApp' },
  });
  const loaded = readProjectConfig(root);
  assert.equal(loaded.source, 'unikit.json');
  assert.equal(project(root).app, 'ConfigApp');

  const mergedDefault = resolveViewport(mergeViewportOptions(loaded.values, {}));
  assert.deepEqual(mergedDefault, {
    width: 390,
    height: 844,
    fixed: true,
    persona: 'ios',
    idiom: 'phone',
    safeArea: { top: 47, right: 0, bottom: 34, left: 0 },
  });

  const mergedOverride = resolveViewport(mergeViewportOptions(loaded.values, { resizable: true, viewport: 'desktop' }));
  assert.equal(mergedOverride.fixed, false);
  assert.equal(mergedOverride.width, 800);
  assert.equal(mergedOverride.persona, 'ios');

  put('unikit.json', { rustraPlugins: ['unikit-rustra-fs'] });
  assert.throws(() => readProjectConfig(root), /--rustra-plugin explicitly/);

  put('unikit.json', { unknownOption: 'x' });
  assert.throws(() => readProjectConfig(root), /unknown option/);

  put('unikit.json', { fixed: true, resizable: true });
  assert.throws(() => readProjectConfig(root), /cannot specify both fixed and resizable/);

  put('unikit.json', { fixed: false, resizable: false });
  assert.throws(() => readProjectConfig(root), /cannot specify both fixed and resizable/);

  put('unikit.json', { resizable: false });
  assert.deepEqual(resolveViewport(mergeViewportOptions(readProjectConfig(root).values, {})), {
    width: 800,
    height: 600,
    fixed: true,
    persona: null,
    idiom: null,
    safeArea: null,
  });

  put('unikit.json', { viewport: 'phone', fixed: false });
  const unlockedPhone = resolveViewport(mergeViewportOptions(readProjectConfig(root).values, {}));
  assert.equal(unlockedPhone.width, 390);
  assert.equal(unlockedPhone.fixed, false);

  put('unikit.json', '{ bad json');
  assert.throws(() => readProjectConfig(root), /Invalid unikit\.json:/);

  rmSync(join(root, 'unikit.json'));
  const external = join(tmpdir(), `unikit-ext-${process.pid}-${Date.now()}.json`);
  writeFileSync(external, JSON.stringify({ profile: 'ios' }));
  t.after(() => rmSync(external, { force: true }));
  symlinkSync(external, join(root, 'unikit.json'));
  assert.throws(() => readProjectConfig(root), /symlinks are not allowed/);
  rmSync(join(root, 'unikit.json'));

  put('unikit.json', { profile: 'ios' });
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  put('package.json', { ...pkg, unikit: { profile: 'ios-phone' } });
  assert.throws(() => readProjectConfig(root), /not both/);
});

test('builtinRustraCatalog discovers package-scoped plugins without modifying app package.json', t => {
  const catalog = builtinRustraCatalog();
  assert.ok(catalog.has('unikit-rustra-fs'));
  assert.ok(catalog.has('unikit-rustra-netinfo'));
  assert.ok(!catalog.has('unikit-rustra-notes'));
  assert.ok(!catalog.has('unikit-rustra-gallery'));
  assert.ok(!catalog.has('unikit-rustra-peer'));

  const { root } = makeApp(t, {
    deps: {
      'react-native-fs': { version: '2.20.0', codegenConfig: { name: 'RNFS' } },
      '@react-native-community/netinfo': { version: '11.0.0', codegenConfig: { name: 'NetInfo' } },
    },
  });
  const beforeManifest = readFileSync(join(root, 'package.json'), 'utf8');

  const discovered = { root, nativePackages: nativePackages(root, 'linux', 'hermes-fabric') };
  rustraPlugins(discovered, []);
  const fsCandidate = discovered.rustraPlugins.find(item => item.name === 'unikit-rustra-fs');
  assert.equal(fsCandidate.status, 'disabled');
  assert.equal(fsCandidate.source, 'builtin');
  assert.equal(fsCandidate.metadataMatch, true);
  assert.deepEqual(fsCandidate.selectArgs, ['--rustra-plugin', 'unikit-rustra-fs']);

  const netCandidate = discovered.rustraPlugins.find(item => item.name === 'unikit-rustra-netinfo');
  assert.equal(netCandidate.status, 'disabled');
  assert.equal(netCandidate.source, 'builtin');
  assert.equal(netCandidate.metadataMatch, false);
  assert.equal(netCandidate.target, '@react-native-community/netinfo');
  assert.match(netCandidate.reason, /found 11\.0\.0/);

  const selected = { root, nativePackages: nativePackages(root, 'linux', 'hermes-fabric') };
  rustraPlugins(selected, ['unikit-rustra-fs']);
  const active = selected.rustraPlugins.find(item => item.name === 'unikit-rustra-fs');
  assert.equal(active.status, 'selected');
  assert.equal(active.source, 'builtin');
  assert.equal(selected.nativePackages.find(dep => dep.name === 'react-native-fs').plugin, 'unikit-rustra-fs');

  generateRustraCrate({ ...selected, pluginDir: join(root, 'crate-out') });
  const cargoToml = readFileSync(join(root, 'crate-out/crate/Cargo.toml'), 'utf8');
  assert.match(cargoToml, /package = "unikit-rustra-fs"/);
  assert.equal(readFileSync(join(root, 'package.json'), 'utf8'), beforeManifest);
});

test('direct dependency plugin takes precedence over built-in catalog entry', t => {
  const { root, put } = makeApp(t, {
    deps: { 'react-native-get-random-values': { version: '1.11.0', codegenConfig: { name: 'RNGetRandomValues' } } },
  });
  const localPlugin = join(root, 'node_modules/unikit-rustra-random');
  cpSync(new URL('../examples/rustra-random/', import.meta.url), localPlugin, { recursive: true });
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  put('package.json', { ...pkg, devDependencies: { 'unikit-rustra-random': '1.0.0' } });

  const plan = { root, nativePackages: nativePackages(root, 'linux', 'hermes-fabric') };
  rustraPlugins(plan, []);
  const matches = plan.rustraPlugins.filter(item => item.name === 'unikit-rustra-random');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].source, undefined);
});

test('unikit check diagnoses versions, built-in plugins, unsupported modules and Expo without stopping at first error', async t => {
  const { root } = makeApp(t, {
    appJson: { expo: { name: 'MobileShop' } },
    deps: {
      react: '19.2.0',
      'react-native': '0.88.0',
      expo: '53.0.0',
      'react-native-fs': { version: '2.20.0', codegenConfig: { name: 'RNFS' } },
      'react-native-maps': { version: '1.20.0', codegenConfig: { name: 'RNMaps' } },
      '@react-native-async-storage/async-storage': { version: '2.2.0', codegenConfig: { name: 'RNCAsyncStorage' } },
    },
  });

  const result = spawnSync(process.execPath, [cli, 'check', root, '--json'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, 'blocked');
  assert.equal(report.app, 'MobileShop');
  assert.equal(report.expo, true);
  assert.equal(report.versions.filter(v => v.status === 'mismatch').length, 2);
  assert.deepEqual(report.nativePackages.ready.map(d => d.name), ['@react-native-async-storage/async-storage']);
  assert.deepEqual(report.nativePackages.unsupported.map(d => d.name), ['react-native-maps']);

  if (process.platform === 'linux' && process.arch === 'x64') {
    assert.deepEqual(report.nativePackages.pluginAvailable.map(d => d.plugin), ['unikit-rustra-fs']);
    assert.match(report.recommendedCommand, /--rustra-plugin unikit-rustra-fs/);
  }

  const text = formatCompatibilityReport(report);
  assert.match(text, /UniKit Check: BLOCKED/);
  assert.match(text, /\[READY\] @react-native-async-storage\/async-storage/);
  assert.match(text, /\[UNSUPPORTED\] react-native-maps/);

  const macReport = await inspectCompatibility(root, { platform: ['macos'] }, { host: 'linux', arch: 'arm64' });
  assert.equal(macReport.platform, 'macos');
  assert.equal(macReport.host.ready, false);
  assert.equal(macReport.status, 'blocked');
  assert.ok(macReport.blockers.some(item => /requires a macos host/.test(item)));
});

test('unikit check blocks unavailable host, rejects unknown engines, preserves flags, and single-quotes shell metacharacters', async t => {
  const { root } = makeApp(t, { appJson: { name: 'ShellProbe' } });
  const foreign = process.platform === 'darwin' ? 'linux' : 'macos';
  const cross = spawnSync(process.execPath, [cli, 'check', root, '--platform', foreign, '--json'], { encoding: 'utf8' });
  assert.equal(cross.status, 1);
  const crossReport = JSON.parse(cross.stdout);
  assert.equal(crossReport.status, 'blocked');
  assert.equal(crossReport.host.ready, false);
  assert.match(crossReport.recommendedCommand, new RegExp(`--platform ${foreign}`));

  const badEngine = spawnSync(process.execPath, [cli, 'check', root, '--engine', 'typo'], { encoding: 'utf8' });
  assert.equal(badEngine.status, 1);
  assert.match(badEngine.stderr, /Unsupported --engine "typo"/);

  const clay = await inspectCompatibility(root, {
    engine: 'clay',
    standalone: true,
    entry: 'index.js',
    app: 'CustomApp',
    viewport: 'phone',
  }, { host: 'linux', arch: 'x64' });
  assert.match(clay.recommendedCommand, /--engine clay --standalone --entry index\.js --app CustomApp --viewport phone/);

  const dangerous = '/tmp/app-$HOME-`echo HIT`-$(id)-\'quoted\'';
  const quoted = shellQuote(dangerous);
  const echoed = spawnSync('/bin/sh', ['-c', `printf '%s' ${quoted}`], { encoding: 'utf8' });
  assert.equal(echoed.status, 0);
  assert.equal(echoed.stdout, dangerous);

  const macLegacy = await inspectCompatibility(root, { platform: ['macos'], engine: 'legacy' }, { host: 'macos', arch: 'arm64' });
  assert.equal(macLegacy.engine, 'hermes-rustra');
  assert.ok(!macLegacy.blockers.some(item => /Unknown macOS engine/.test(item)));

  const macBun = await inspectCompatibility(root, { platform: ['macos'], engine: 'bun' }, { host: 'macos', arch: 'arm64' });
  assert.equal(macBun.engine, 'bun');

  const linuxLegacyViewport = await inspectCompatibility(root, { engine: 'legacy', viewport: 'phone' }, { host: 'linux', arch: 'x64' });
  assert.equal(linuxLegacyViewport.status, 'blocked');
  assert.ok(linuxLegacyViewport.blockers.some(item => /not supported with Linux --engine legacy/.test(item)));

  const linuxLegacyPlain = await inspectCompatibility(root, { engine: 'legacy' }, { host: 'linux', arch: 'x64' });
  assert.doesNotMatch(linuxLegacyPlain.mobileCommand, /--profile ios-phone/);

  const dashApp = await inspectCompatibility(root, { app: '-x' }, { host: 'linux', arch: 'x64' });
  assert.match(dashApp.recommendedCommand, /--app=-x/);

  const brokenDep = makeApp(t, { appJson: { name: 'BrokenDep' } });
  const badPkg = join(brokenDep.root, 'node_modules/bad-pkg');
  mkdirSync(badPkg, { recursive: true });
  writeFileSync(join(badPkg, 'package.json'), '{ invalid');
  const rootPkg = JSON.parse(readFileSync(join(brokenDep.root, 'package.json'), 'utf8'));
  writeFileSync(join(brokenDep.root, 'package.json'), JSON.stringify({ ...rootPkg, dependencies: { ...rootPkg.dependencies, 'bad-pkg': '1.0.0' } }));
  const brokenRes = spawnSync(process.execPath, [cli, 'check', brokenDep.root, '--json'], { encoding: 'utf8' });
  assert.equal(brokenRes.status, 1);
  const brokenReport = JSON.parse(brokenRes.stdout);
  assert.equal(brokenReport.status, 'blocked');
  assert.ok(brokenReport.blockers.some(item => /Failed to scan native packages/.test(item)));
});

test('unikit check returns exit code 0 when core requirements match and lists built-in plugins ready to enable', t => {
  const { root } = makeApp(t, {
    appJson: { name: 'CleanApp' },
    deps: {
      '@react-native-async-storage/async-storage': { version: '2.2.0', codegenConfig: { name: 'RNCAsyncStorage' } },
      'react-native-fs': { version: '2.20.0', codegenConfig: { name: 'RNFS' } },
    },
  });
  const result = spawnSync(process.execPath, [cli, 'check', root], { encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /UniKit Check: READY/);
  assert.match(result.stdout, /Project: CleanApp/);
  if (process.platform === 'linux' && process.arch === 'x64') {
    assert.match(result.stdout, /\[PLUGIN AVAILABLE\] react-native-fs@2\.20\.0 -> unikit-rustra-fs/);
    assert.match(result.stdout, /--rustra-plugin unikit-rustra-fs/);
  }
});

test('init.js wires Linux AccessibilityManager to Rustra accessibilityState and validates Vibration safely', async () => {
  const calls = [];
  const api = {
    nativeModuleProxy: {},
    nativePerformanceNow: () => 0,
    __unikitOSVersion: '6.12.0',
    __unikitSystemName: 'Linux',
    __unikitNative: {
      invokeTyped(name, args) {
        calls.push([name, { ...args }]);
        if (name === 'accessibilityState') {
          return { screenReader: true, reduceMotion: true, highContrast: true };
        }
        return {};
      },
    },
  };
  runInNewContext(init, api);

  const query = method => new Promise(resolve => api.nativeModuleProxy.AccessibilityManager[method](resolve));
  assert.equal(await query('getCurrentVoiceOverState'), true);
  assert.equal(await query('getCurrentReduceMotionState'), true);
  assert.equal(await query('getCurrentDarkerSystemColorsState'), true);
  assert.equal(calls.filter(([name]) => name === 'accessibilityState').length, 3);

  const { Vibration } = api.nativeModuleProxy;
  assert.deepEqual({ ...Vibration.getConstants() }, {});
  assert.doesNotThrow(() => Vibration.vibrate(250));
  assert.doesNotThrow(() => Vibration.vibrateByPattern([0, 100, 50]));
  assert.doesNotThrow(() => Vibration.cancel());
  assert.throws(() => Vibration.vibrate('bad'), { name: 'TypeError', message: /expects a duration/ });
  assert.throws(() => Vibration.vibrateByPattern([-1]), { name: 'TypeError', message: /non-negative numbers/ });
});

test('bundlePortableApp wires PlatformColor, DynamicColorIOS and Vibration in a real RN 0.89.1 bundle', { skip: !existsSync(rnJsRoot) }, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'unikit-color-bundle-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const nm = dirname(rnJsRoot);
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: 'color-probe',
    version: '1.0.0',
    dependencies: {
      react: '19.3.0',
      'react-native': '0.89.1',
      metro: '0.88.2',
      '@react-native/metro-config': '0.89.1',
    },
  }));
  writeFileSync(join(root, 'app.json'), JSON.stringify({ name: 'ColorProbe' }));
  writeFileSync(join(root, 'babel.config.js'), "module.exports = { presets: ['module:@react-native/babel-preset'] };\n");
  writeFileSync(join(root, 'metro.config.js'), `const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');
module.exports = mergeConfig(getDefaultConfig(__dirname), {
  watchFolders: [${JSON.stringify(dirname(nm))}],
  resolver: { nodeModulesPaths: [${JSON.stringify(nm)}] },
});
`);
  symlinkSync(nm, join(root, 'node_modules'));
  writeFileSync(join(root, 'index.js'), `import React from 'react';
import { Appearance, AppRegistry, DynamicColorIOS, PlatformColor, Text, Vibration, processColor } from 'react-native';

function Probe() {
  Vibration.vibrate(50);
  const light = {
    label: processColor(PlatformColor('label')),
    blue: processColor(PlatformColor('systemBlue')),
    fallback: processColor(PlatformColor('missingToken', { fallback: '#123456' })),
    dynamic: processColor(DynamicColorIOS({ light: '#112233', dark: '#aabbcc' })),
  };
  Appearance.setColorScheme('dark');
  const dark = {
    label: processColor(PlatformColor('label')),
    blue: processColor(PlatformColor('systemBlue')),
    dynamic: processColor(DynamicColorIOS({ light: '#112233', dark: '#aabbcc' })),
  };
  return <Text>{JSON.stringify({ light, dark })}</Text>;
}
AppRegistry.registerComponent('ColorProbe', () => Probe);
`);

  const outDir = join(root, 'out');
  mkdirSync(outDir);
  const bundlePath = await bundlePortableApp(project(root), outDir);
  const code = readFileSync(bundlePath, 'utf8');
  const { promise, resolve, reject } = Promise.withResolvers();
  const timer = setTimeout(() => reject(new Error('ColorProbe did not render')), 10000);
  function visit(nodes) {
    for (const node of nodes) {
      if (node.name === 'RCTRawText') resolve(node.props.text);
      else if (node.children) visit(node.children);
    }
  }
  const surface = createSurface('ColorProbe', code, msg => {
    if (msg.type === 'commit') visit(msg.tree);
  }, reject, { data: join(root, 'data') });
  try {
    surface.receive({ type: 'size', width: 390, height: 844, scale: 1 });
    const parsed = JSON.parse(await promise);
    assert.deepEqual(parsed.light, {
      label: 0xff000000,
      blue: 0xff007aff,
      fallback: 0xff123456,
      dynamic: 0xff112233,
    });
    assert.deepEqual(parsed.dark, {
      label: 0xffffffff,
      blue: 0xff0a84ff,
      dynamic: 0xffaabbcc,
    });
  } finally {
    clearTimeout(timer);
    await surface.close();
  }
});

test('static StyleSheet.create PlatformColor and DynamicColorIOS update live on Appearance toggle without losing React state', { skip: !existsSync(rnJsRoot) }, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'unikit-live-theme-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const nm = dirname(rnJsRoot);
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: 'theme-probe',
    version: '1.0.0',
    dependencies: {
      react: '19.3.0',
      'react-native': '0.89.1',
      metro: '0.88.2',
      '@react-native/metro-config': '0.89.1',
    },
  }));
  writeFileSync(join(root, 'app.json'), JSON.stringify({ name: 'ThemeProbe' }));
  writeFileSync(join(root, 'babel.config.js'), "module.exports = { presets: ['module:@react-native/babel-preset'] };\n");
  writeFileSync(join(root, 'metro.config.js'), `const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');
module.exports = mergeConfig(getDefaultConfig(__dirname), {
  watchFolders: [${JSON.stringify(dirname(nm))}],
  resolver: { nodeModulesPaths: [${JSON.stringify(nm)}] },
});
`);
  symlinkSync(nm, join(root, 'node_modules'));
  writeFileSync(join(root, 'index.js'), `import React, { useEffect, useRef, useState } from 'react';
import { Appearance, AppRegistry, DynamicColorIOS, Modal, PlatformColor, Pressable, StyleSheet, Text, View } from 'react-native';

const styles = StyleSheet.create({
  screen: { backgroundColor: PlatformColor('systemBackground') },
  card: { backgroundColor: DynamicColorIOS({ light: '#f2f4f8', dark: '#1c1f26' }) },
  title: { color: PlatformColor('label') },
  modalBox: { backgroundColor: PlatformColor('secondarySystemBackground') },
});

function ThemeProbe() {
  const [count, setCount] = useState(0);
  const [staticOverride, setStaticOverride] = useState(false);
  const nativeBoxRef = useRef(null);
  useEffect(() => {
    nativeBoxRef.current?.setNativeProps({
      style: { backgroundColor: PlatformColor('systemBlue'), opacity: 0.7 },
    });
  }, []);
  return (
    <View testID="screen" style={styles.screen}>
      <View testID="card" style={styles.card}>
        <Text testID="title" style={staticOverride ? { color: '#ff0000' } : styles.title}>{String(count)}</Text>
      </View>
      <View ref={nativeBoxRef} testID="nativeBox" style={{ width: 20, height: 20 }} />
      <Modal visible transparent animationType="none">
        <View testID="modalBox" style={styles.modalBox} />
      </Modal>
      <Pressable testID="bump" onPress={() => setCount(c => c + 1)}>
        <Text>Bump</Text>
      </Pressable>
      <Pressable testID="makeStatic" onPress={() => setStaticOverride(true)}>
        <Text>Static</Text>
      </Pressable>
    </View>
  );
}
AppRegistry.registerComponent('ThemeProbe', () => ThemeProbe);
`);

  const outDir = join(root, 'out');
  mkdirSync(outDir);
  const bundlePath = await bundlePortableApp(project(root), outDir);
  const code = readFileSync(bundlePath, 'utf8');

  let bumpTag = null;
  let staticTag = null;
  function readTree(nodes) {
    const out = {};
    function walk(list) {
      for (const node of list ?? []) {
        if (node.props?.testID === 'screen') out.screenBg = node.props.backgroundColor;
        if (node.props?.testID === 'card') out.cardBg = node.props.backgroundColor;
        if (node.props?.testID === 'nativeBox') {
          out.nativeBg = node.props.backgroundColor;
          out.nativeOpacity = node.props.opacity;
        }
        if (node.props?.testID === 'modalBox') out.modalBg = node.props.backgroundColor;
        if (node.props?.testID === 'bump') bumpTag = node.tag;
        if (node.props?.testID === 'makeStatic') staticTag = node.tag;
        if (node.props?.testID === 'title') {
          out.titleColor = node.props.color;
          out.count = node.children?.[0]?.props?.text;
        }
        walk(node.children);
      }
    }
    walk(nodes);
    return out;
  }

  let latest;
  let sendNext;
  const waitCommit = pred => new Promise((resolve, reject) => {
    if (latest && pred(latest)) return resolve(latest);
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for commit; latest=${JSON.stringify(latest)}`)), 5000);
    sendNext = snap => {
      if (pred(snap)) {
        clearTimeout(timer);
        sendNext = null;
        resolve(snap);
      }
    };
  });

  let lastRevision = 0;
  const surface = createSurface('ThemeProbe', code, msg => {
    if (msg.type === 'commit') {
      lastRevision = msg.revision;
      latest = readTree(msg.tree);
      const boxes = [];
      if (bumpTag) boxes.push([bumpTag, 0, 0, 100, 40]);
      if (staticTag) boxes.push([staticTag, 0, 50, 100, 40]);
      surface.receive({ type: 'layout', revision: msg.revision, boxes });
      sendNext?.(latest);
    }
  }, error => { throw error; }, { data: join(root, 'data') });

  try {
    surface.receive({ type: 'size', width: 390, height: 844, scale: 1 });
    const initial = await waitCommit(s => s.count === '0' && s.nativeBg === 0xff007aff);
    assert.deepEqual(initial, {
      screenBg: 0xffffffff,
      cardBg: 0xfff2f4f8,
      titleColor: 0xff000000,
      nativeBg: 0xff007aff,
      nativeOpacity: 0.7,
      modalBg: 0xfff2f2f7,
      count: '0',
    });

    surface.receive({ type: 'appearance', dark: true });
    const dark = await waitCommit(s => s.screenBg === 0xff000000);
    assert.deepEqual(dark, {
      screenBg: 0xff000000,
      cardBg: 0xff1c1f26,
      titleColor: 0xffffffff,
      nativeBg: 0xff0a84ff,
      nativeOpacity: 0.7,
      modalBg: 0xff1c1c1e,
      count: '0',
    });

    assert.ok(bumpTag, 'Expected bump Pressable tag');
    surface.receive({ type: 'click', revision: lastRevision, tag: bumpTag });
    const darkBumped = await waitCommit(s => s.count === '1');
    assert.deepEqual(darkBumped, {
      screenBg: 0xff000000,
      cardBg: 0xff1c1f26,
      titleColor: 0xffffffff,
      nativeBg: 0xff0a84ff,
      nativeOpacity: 0.7,
      modalBg: 0xff1c1c1e,
      count: '1',
    });

    assert.ok(staticTag, 'Expected static override Pressable tag');
    surface.receive({ type: 'click', revision: lastRevision, tag: staticTag });
    const staticSet = await waitCommit(s => s.titleColor === 0xffff0000);
    assert.equal(staticSet.titleColor, 0xffff0000);

    surface.receive({ type: 'appearance', dark: false });
    const lightAgain = await waitCommit(s => s.screenBg === 0xffffffff);
    assert.deepEqual(lightAgain, {
      screenBg: 0xffffffff,
      cardBg: 0xfff2f4f8,
      titleColor: 0xffff0000,
      nativeBg: 0xff007aff,
      nativeOpacity: 0.7,
      modalBg: 0xfff2f2f7,
      count: '1',
    });
  } finally {
    await surface.close();
  }
});

test('PlatformColorValueTypes resolves Apple semantic colors, fallbacks, and DynamicColorIOS by appearance', { skip: !existsSync(rnJsRoot) }, async () => {
  const parseArgsSrc = readFileSync(join(rnJsRoot, 'Libraries/StyleSheet/parsePlatformColorArgs.js'), 'utf8');
  const normalizeColorsPkg = join(dirname(rnJsRoot), '@react-native/normalize-colors/index.js');
  const normalizeColorFn = (await import(normalizeColorsPkg)).default;
  const src = readFileSync(new URL('../src/rn/PlatformColorValueTypes.js', import.meta.url), 'utf8');

  let scheme = 'light';
  const parseArgs = args => {
    const last = args[args.length - 1];
    const hasFallback = last != null && typeof last === 'object' && typeof last.fallback === 'string';
    return { names: (hasFallback ? args.slice(0, -1) : args).filter(a => typeof a === 'string'), fallback: hasFallback ? last.fallback : null };
  };
  assert.ok(parseArgsSrc.includes('parsePlatformColorArgs'));

  const transformed = src
    .replace(/^import parsePlatformColorArgs from 'unikit:parsePlatformColorArgs';\n/, '')
    .replace(/export const /g, 'exports.');
  const exports = {};
  const normalizeColor = color => {
    if (typeof color === 'object' && color != null) {
      const normalized = exports.normalizeColorObject(color);
      if (normalized != null) return normalized;
    }
    if (typeof color === 'string' || typeof color === 'number') return normalizeColorFn(color);
    return null;
  };
  runInNewContext(transformed, {
    exports,
    parsePlatformColorArgs: parseArgs,
    require: id => (id === 'unikit:normalizeColor' ? { default: normalizeColor } : {}),
    nativeModuleProxy: { Appearance: { getColorScheme: () => scheme } },
  });

  const label = exports.PlatformColor('label');
  const blue = exports.PlatformColor('systemBlue');
  const fallback = exports.PlatformColor('unknownColor', { fallback: '#123456' });
  const dynamic = exports.DynamicColorIOSPrivate({ light: '#112233', dark: '#aabbcc' });

  assert.equal(exports.processColorObject(exports.normalizeColorObject(label)), 0xff000000);
  assert.equal(exports.processColorObject(exports.normalizeColorObject(blue)), 0xff007aff);
  assert.equal(exports.processColorObject(exports.normalizeColorObject(fallback)), 0xff123456);
  assert.equal(exports.processColorObject(exports.normalizeColorObject(dynamic)), 0xff112233);

  scheme = 'dark';
  assert.equal(exports.processColorObject(exports.normalizeColorObject(label)), 0xffffffff);
  assert.equal(exports.processColorObject(exports.normalizeColorObject(blue)), 0xff0a84ff);
  assert.equal(exports.processColorObject(exports.normalizeColorObject(dynamic)), 0xffaabbcc);
});
