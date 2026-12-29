import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createContext, runInContext} from 'node:vm';
import {bundleMobile} from '../../src/mobile.mjs';
import {project} from '../../src/project.mjs';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'unikit-services-')));
const read = file => readFileSync(file, 'utf8');
async function exercise(platform) {
  const dir = join(root, platform);
  await bundleMobile({...project(root), app: 'Services', engine: 'clay'}, platform, dir);
  const bridge = read(join(dir, 'bridge.js'));
  const app = read(join(dir, 'app.bundle.js'));
  const requests = [];
  let committed = false, message, text = '';
  const receive = json => { if (JSON.parse(json).type === 'commit') committed = true; };
  const g = createContext({
    __unikitEncode: text => Buffer.from(text).toString('base64'),
    __unikitDecode: encoded => Buffer.from(encoded, 'base64').toString('utf8'),
    __unikitByteLength: text => Buffer.byteLength(text), __unikitUUID: () => crypto.randomUUID(),
    __unikitLog() {}, __unikitWake() {}, __unikitNow: () => 12,
    __unikitPost: receive,
    __unikitLoadApp: () => runInContext(app, g),
  });
  if (platform === 'android') {
    const web = file => read(`runtime/rust/android/web/${file}`);
    Object.assign(g, {location: {search: '?os=15&api=35'}, URLSearchParams, performance,
      setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
      importScripts(file) { runInContext(file === '/bridge.js' ? bridge : file === '/app.bundle.js' ? app : web('services.js'), g); },
      addEventListener(type, handler) { if (type === 'message') message = handler; },
      postMessage(payload) {
        if (typeof payload === 'string') return receive(payload);
        if (!payload.service) return;
        const {id, op, args} = payload.service;
        requests.push(op);
        if (op === 'clipboardSet') text = args.value;
        if (!id) return;
        const value = op === 'clipboardGet' ? text : op === 'share' ? {action: 'sharedAction'} : true;
        queueMicrotask(() => message({data: {serviceResult: JSON.stringify({id, ok: true, value})}}));
      },
    });
    runInContext(web('worker.js'), g);
    message({data: {start: [360, 600, 2]}});
  } else {
    const swift = read('runtime/rust/ios/Sources/HostBridge.swift');
    Object.assign(g, {
      __unikitA11yQuery: key => key === 'reduceMotion', __unikitA11yAnnounce: () => requests.push('announce'),
      __unikitVibrate: () => requests.push('vibrate'), __unikitClipboardRead: () => text,
      __unikitClipboardWrite(value) { text = value; return true; },
      __unikitSheet() {}, __unikitDismissSheet() {},
      __unikitShare(options, fail, success) { requests.push('share'); success(true, 'test'); },
    });
    runInContext(swift.match(/private static let modulesScript = """\r?\n([\s\S]*?)\r?\n *"""/)[1], g);
    runInContext(bridge, g);
    g.__unikitStart(360, 600, 2);
  }
  try {
    assert.ok(g.serviceResults, 'RN entry did not run');
    const result = await g.serviceResults;
    assert.deepEqual(Array.from(result), [platform, true, '서울🚆', 'sharedAction']);
    for (let i = 0; i < 10 && !committed; i++) {
      g.__unikitTick();
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.ok(committed);
    for (const name of ['announce', 'vibrate', 'share', ...(platform === 'android' ? ['toast'] : [])]) assert.ok(requests.includes(name), name);
    console.log(`${platform}: RN 0.89.1 public service calls reached host bindings in VM (not a device)`);
  } finally {
    if (message) message({data: {close: 1}});
    else g.__unikitClose();
  }
}

try {
  for (const file of ['package.json', 'bun.lock']) copyFileSync(join('runtime/js', file), join(root, file));
  execFileSync('bun', ['install', '--ignore-scripts', '--frozen-lockfile'], {cwd: root});
  writeFileSync(join(root, 'babel.config.js'), "module.exports = {presets: ['module:@react-native/babel-preset']};");
  writeFileSync(join(root, 'index.js'), `
    import React from 'react';
    import {AccessibilityInfo, AppRegistry, Clipboard, Platform, Share, Text, ToastAndroid, Vibration} from 'react-native';
    globalThis.serviceResults = (async () => {
      if (Platform.OS === 'android') ToastAndroid.show('Hello', ToastAndroid.SHORT);
      AccessibilityInfo.announceForAccessibility('Ready');
      Vibration.vibrate(30);
      Clipboard.setString('서울🚆');
      return [Platform.OS, await AccessibilityInfo.isReduceMotionEnabled(), await Clipboard.getString(),
        (await Share.share({message: 'Ticket'})).action];
    })();
    AppRegistry.registerComponent('Services', () => () => <Text>Ready</Text>);
  `);
  for (const platform of ['android', 'ios']) await exercise(platform);
} finally {
  rmSync(root, {recursive: true, force: true});
}
