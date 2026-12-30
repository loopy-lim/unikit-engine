module.exports = invoke => ({
  snapshot(html, width, height) {
    return invoke('staticWebView', {html, width, height}).uri;
  },
});
