import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {createContext, runInContext} from 'node:vm';
import {mobileBridge} from '../src/mobile.mjs';

const source = readFileSync(new URL('../runtime/rust/ios/Sources/HostBridge.swift', import.meta.url), 'utf8');
const script = source.match(/private static let modulesScript = """\r?\n([\s\S]*?)\r?\n *"""/)?.[1];
assert.ok(script, 'HostBridge.swift must keep the __unikitModules bootstrap in modulesScript');
assert.ok(!script.includes('\\'), 'Swift multi-line literals cannot carry JS escapes');

const nativeNames = ['__unikitA11yQuery', '__unikitA11yAnnounce', '__unikitVibrate', '__unikitClipboardRead',
  '__unikitClipboardWrite', '__unikitSheet', '__unikitShare', '__unikitDismissSheet'];
const keys = {getCurrentBoldTextState: 'boldText', getCurrentGrayscaleState: 'grayscale',
  getCurrentInvertColorsState: 'invertColors', getCurrentReduceMotionState: 'reduceMotion',
  getCurrentReduceTransparencyState: 'reduceTransparency', getCurrentVoiceOverState: 'voiceOver',
  getCurrentDarkerSystemColorsState: 'darkerSystemColors', getCurrentPrefersCrossFadeTransitionsState: 'prefersCrossFadeTransitions',
  getCurrentShowBordersState: 'showBorders'};

const plain = value => JSON.parse(JSON.stringify(value));

function services(overrides = {}) {
  const calls = [];
  const states = {boldText: true, grayscale: false, invertColors: false, reduceMotion: true, darkerSystemColors: false,
    prefersCrossFadeTransitions: false, reduceTransparency: false, showBorders: false, voiceOver: false};
  const g = createContext({
    __unikitA11yQuery: key => { calls.push(['query', key]); return states[key]; },
    __unikitA11yAnnounce: (...args) => calls.push(['announce', ...args]),
    __unikitVibrate: ms => calls.push(['vibrate', ms]),
    __unikitClipboardRead: () => '한글🚆',
    __unikitClipboardWrite: text => { calls.push(['write', text]); return true; },
    __unikitSheet: (options, callback) => calls.push(['sheet', options, callback]),
    __unikitShare: (options, failure, success) => calls.push(['share', options, failure, success]),
    __unikitDismissSheet: () => calls.push(['dismiss']),
    console: {warn: message => calls.push(['warn', message]), log() {}, info() {}, error() {}, debug() {}, trace() {}},
    ...overrides,
  });
  runInContext(script, g);
  return {g, modules: g.__unikitModules, calls};
}

test('iOS service modules require every native block, leave no block globals behind', () => {
  const {g, modules, calls} = services();
  assert.deepEqual(Object.keys(modules).sort(), ['AccessibilityManager', 'ActionSheetManager', 'Clipboard', 'Vibration']);
  for (const name of nativeNames) assert.equal(name in g, false, `${name} must be consumed`);
  assert.deepEqual(calls, []);
  const broken = createContext({console: {warn() {}, log() {}, info() {}, error() {}, debug() {}, trace() {}}});
  for (const name of nativeNames.slice(1)) broken[name] = () => {};
  assert.throws(() => runInContext(script, broken), /Missing native service __unikitA11yQuery/);
});

test('AccessibilityManager answers the RN 0.89.1 state queries, validates callbacks and announces with iOS options', () => {
  const {modules, calls} = services();
  const {AccessibilityManager: a11y} = modules;
  for (const [method, key] of Object.entries(keys)) {
    const answers = [];
    a11y[method](value => answers.push(value), () => assert.fail('onError must not run'));
    assert.deepEqual(answers, [key === 'boldText' || key === 'reduceMotion']);
  }
  assert.deepEqual(calls, [...Object.values(keys)].map(key => ['query', key]));
  assert.throws(() => a11y.getCurrentVoiceOverState(null, () => {}), /onSuccess must be a function/);
  assert.throws(() => a11y.getCurrentVoiceOverState(() => {}, 'x'), /onError must be a function/);
  a11y.announceForAccessibility('열차');
  a11y.announceForAccessibilityWithOptions('버스', {queue: true, priority: 'high'});
  a11y.announceForAccessibilityWithOptions('보도', {});
  assert.deepEqual(calls.slice(-3), [['announce', '열차', false, null], ['announce', '버스', true, 'high'], ['announce', '보도', false, null]]);
  assert.throws(() => a11y.announceForAccessibility(42), /announcement must be a string/);
  assert.throws(() => a11y.announceForAccessibilityWithOptions('버스', null), /options must be an object/);
  assert.throws(() => a11y.announceForAccessibilityWithOptions('버스', {queue: 'yes'}), /queue must be a boolean/);
  assert.throws(() => a11y.announceForAccessibilityWithOptions('버스', {priority: 'urgent'}), /priority must be low, default or high/);
});

test('Vibration forwards finite durations and treats the Android-only pattern API as unavailable', () => {
  const {modules, calls} = services();
  modules.Vibration.vibrate(400);
  modules.Vibration.vibrateByPattern([0, 400]);
  modules.Vibration.cancel();
  assert.deepEqual(calls, [['vibrate', 400], ['warn', 'Vibration.vibrateByPattern does not have an iOS implementation'],
    ['warn', 'Vibration.cancel does not have an iOS implementation']]);
  assert.throws(() => modules.Vibration.vibrate('400'), /expects a duration/);
  assert.throws(() => modules.Vibration.vibrate(NaN), /expects a duration/);
  assert.throws(() => modules.Vibration.vibrate(), /expects a duration/);
  assert.deepEqual(plain(modules.Vibration.getConstants()), {});
});

test('Clipboard resolves text, rejects oversize reads and refuses non-string or oversize writes', async () => {
  const {modules, calls} = services();
  assert.equal(await modules.Clipboard.getString(), '한글🚆');
  modules.Clipboard.setString('복사');
  assert.deepEqual(calls, [['write', '복사']]);
  assert.throws(() => modules.Clipboard.setString(1), /content must be a string/);
  const refused = services({__unikitClipboardWrite: () => false, __unikitClipboardRead: () => null}).modules.Clipboard;
  assert.throws(() => refused.setString('x'), /Invalid clipboard text/);
  await assert.rejects(refused.getString(), /Invalid clipboard data/);
  const empty = services({__unikitClipboardRead: () => ''}).modules.Clipboard;
  assert.equal(await empty.getString(), '');
});

test('ActionSheetManager shares text only and completes or fails exactly once through the native sheet', async () => {
  const {modules, calls} = services();
  const manager = modules.ActionSheetManager;
  let request;
  const answer = new Promise(resolve => { manager.showShareActionSheetWithOptions(
    {message: '안내', url: 'https://example.com', subject: '제목', excludedActivityTypes: ['com.apple.UIKit.activity.AirDrop']},
    error => resolve(['failure', error]), (completed, type) => resolve(['success', completed, type])); });
  [request] = calls[0].slice(1);
  assert.deepEqual(plain(request), {message: '안내', url: 'https://example.com', subject: '제목', excludedActivityTypes: ['com.apple.UIKit.activity.AirDrop']});
  calls[0][3](true, 'com.apple.UIKit.activity.CopyToPasteboard');
  assert.deepEqual(await answer, ['success', true, 'com.apple.UIKit.activity.CopyToPasteboard']);
  let failed;
  manager.showShareActionSheetWithOptions({}, error => { failed = error; }, () => assert.fail('success must not run'));
  calls[1][2]({message: 'No window to present the share sheet'});
  assert.deepEqual(plain(failed), {message: 'No window to present the share sheet'});
  assert.deepEqual(plain(calls[1][1]), {message: null, url: null, subject: null, excludedActivityTypes: []});
  assert.throws(() => manager.showShareActionSheetWithOptions(null, () => {}, () => {}), /options must be an object/);
  assert.throws(() => manager.showShareActionSheetWithOptions({url: 5}, () => {}, () => {}), /options.url must be a string/);
  assert.throws(() => manager.showShareActionSheetWithOptions({message: 'x'}, null, () => {}), /failureCallback must be a function/);
  assert.throws(() => manager.showShareActionSheetWithOptions({message: 'x'}, () => {}, null), /successCallback must be a function/);
  assert.throws(() => manager.showShareActionSheetWithOptions({message: 'x', excludedActivityTypes: [1]}, () => {}, () => {}),
    /excludedActivityTypes must be an array of strings/);
  const select = () => {};
  manager.showActionSheetWithOptions({title: '제목', options: ['삭제', '취소'], cancelButtonIndex: 1, destructiveButtonIndices: [0]}, select);
  assert.deepEqual(plain(calls[2].slice(0, 2)), ['sheet', {title: '제목', message: null, options: ['삭제', '취소'], cancelButtonIndex: 1,
    destructiveButtonIndices: [0], disabledButtonIndices: []}]);
  assert.equal(calls[2][2], select);
  assert.throws(() => manager.showActionSheetWithOptions({options: '삭제'}, () => {}), /options.options must be an array of strings/);
  assert.throws(() => manager.showActionSheetWithOptions({options: ['삭제']}, 'x'), /callback must be a function/);
  manager.dismissActionSheet();
  assert.deepEqual(calls[3], ['dismiss']);
});

test('bridge bootstrap registers the services beside the network registry and consumes __unikitModules', async () => {
  const messages = [];
  const {g} = services({
    __unikitEncode: text => Buffer.from(text).toString('base64'),
    __unikitDecode: encoded => Buffer.from(encoded, 'base64').toString('utf8'),
    __unikitByteLength: text => Buffer.byteLength(text),
    __unikitUUID: () => crypto.randomUUID(),
    __unikitPost: json => messages.push(JSON.parse(json)),
    __unikitWake() {},
    __unikitNow: () => 12,
  });
  runInContext(mobileBridge('Probe', 'ios'), g);
  const {AccessibilityManager, Vibration, Clipboard, ActionSheetManager, Networking, WebSocketModule, BlobModule} = g.nativeModuleProxy;
  assert.equal(typeof AccessibilityManager.getCurrentVoiceOverState, 'function');
  assert.equal(typeof Vibration.vibrate, 'function');
  assert.equal(typeof Clipboard.getString, 'function');
  assert.equal(typeof ActionSheetManager.showShareActionSheetWithOptions, 'function');
  assert.equal(typeof Networking.sendRequest, 'function');
  assert.equal(typeof WebSocketModule.connect, 'function');
  assert.equal(typeof BlobModule.createFromParts, 'function');
  assert.equal('__unikitModules' in g, false);
  assert.equal(await Clipboard.getString(), '한글🚆');
  assert.equal(messages.length, 0);
  g.__unikitClose();
});
