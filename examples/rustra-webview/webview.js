const React = require('react');
const {Image, StyleSheet} = require('react-native');
const supported = new Set(['source', 'style', 'testID', 'accessibilityLabel']);
const disabled = new Set(['javaScriptEnabled', 'scrollEnabled', 'domStorageEnabled', 'allowFileAccess']);

const WebView = React.forwardRef(function WebView(props, ref) {
  if (ref != null) throw new Error('Static WebView does not support imperative refs');
  for (const key of Object.keys(props)) {
    if (!supported.has(key) && !(disabled.has(key) && props[key] === false)) {
      throw new Error(`Unsupported static WebView prop: ${key}`);
    }
  }
  const {source, style, testID, accessibilityLabel} = props;
  if (!source || typeof source.html !== 'string' || Object.keys(source).some(key => key !== 'html')) {
    throw new Error('Static WebView requires source={{html}} without URI, base URL or headers');
  }
  const {width, height} = StyleSheet.flatten(style) || {};
  if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 1024) || width * height > 175000) {
    throw new RangeError('Static WebView requires bounded integer style.width and style.height');
  }
  const html = source.html;
  if (html.length > 32768) throw new RangeError('Static WebView HTML exceeds 32768 bytes');
  const uri = React.useMemo(() => globalThis.nativeModuleProxy.UniKitStaticWebView.snapshot(html, width, height),
    [html, width, height]);
  return React.createElement(Image, {source: {uri}, style, testID, accessibilityLabel, resizeMode: 'stretch'});
});

module.exports = WebView;
module.exports.default = WebView;
module.exports.WebView = WebView;
