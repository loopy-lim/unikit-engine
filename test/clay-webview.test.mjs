import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const require = createRequire(import.meta.url);
const plugin = '../examples/rustra-webview/';
const metadata = require(`${plugin}package.json`).unikitRustra;
const entry = readFileSync(new URL(plugin + metadata.packageEntry, import.meta.url), 'utf8');

function fixture() {
  const calls = [];
  const adapter = require(plugin + metadata.adapter)((command, args) => {
    calls.push([command, {...args}]);
    return {uri: 'data:image/png;base64,test'};
  });
  const module = {exports: {}};
  const deps = {
    react: {forwardRef: fn => fn, useMemo: fn => fn(), createElement: (type, props) => ({type, props})},
    'react-native': {Image: 'Image', StyleSheet: {flatten: style => style}},
  };
  runInNewContext(entry, {module, require: name => deps[name], nativeModuleProxy: {[metadata.module]: adapter}});
  return {WebView: module.exports, calls};
}

const props = {source: {html: '<b>offline</b>'}, style: {width: 160, height: 100}};

test('WebView named and default imports pass the static viewport to Rustra and render RN Image', () => {
  const {WebView, calls} = fixture();
  assert.equal(WebView, WebView.default);
  assert.equal(WebView, WebView.WebView);
  const image = WebView({...props, javaScriptEnabled: false, scrollEnabled: false});
  assert.equal(image.type, 'Image');
  assert.equal(image.props.source.uri, 'data:image/png;base64,test');
  assert.deepEqual(calls, [['staticWebView', {html: props.source.html, ...props.style}]]);
});

test('WebView rejects navigation, resources, refs, active props and invalid dimensions before invoking Rustra', () => {
  const {WebView, calls} = fixture();
  for (const extras of [{source: {uri: 'https://example.org'}}, {source: {...props.source, baseUrl: 'file:///'}},
    {source: {...props.source, headers: {}}}, {javaScriptEnabled: true}, {scrollEnabled: true}, {allowFileAccess: true},
    {onMessage() {}}, {onNavigationStateChange() {}}, {onShouldStartLoadWithRequest() {}}, {injectedJavaScript: '1'},
    {style: {width: '100%', height: 1}}, {style: {width: 500, height: 500}}, {source: {html: 'x'.repeat(32769)}}]) {
    assert.throws(() => WebView({...props, ...extras}), /[Ss]tatic WebView/);
  }
  assert.throws(() => WebView(props, {}), /refs/);
  assert.equal(calls.length, 0);
});
