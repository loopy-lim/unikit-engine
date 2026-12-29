// Worker that hosts the RN bundle. Workers have no window or document, so the bundle sees the
// same kind of bare global it sees on the desktop vm host, and nothing from the WebView UI.
(function () {
  'use strict';
  const g = globalThis;
  // Keep the native schedulers before init.js replaces the globals with its own.
  const nativeTimers = Object.freeze({
    setTimeout: g.setTimeout.bind(g),
    clearTimeout: g.clearTimeout.bind(g),
    setInterval: g.setInterval.bind(g),
    clearInterval: g.clearInterval.bind(g),
    queueMicrotask: g.queueMicrotask.bind(g),
    now: g.performance.now.bind(g.performance),
  });
  Object.defineProperty(g, '__unikitNativeTimers', {value: nativeTimers});

  const params = new URLSearchParams(g.location.search);
  const send = message => g.postMessage(message);
  const format = value => {
    if (value instanceof Error) return value.stack || String(value);
    if (value && typeof value === 'object') {
      try { return JSON.stringify(value); } catch (error) { return String(value); }
    }
    return String(value);
  };
  const line = level => (...args) => g.__unikitLog(level + ' ' + args.map(format).join(' '));

  g.__unikitLog = text => send({log: String(text)});
  g.console = {log: line('log'), info: line('info'), warn: line('warn'), error: line('error'),
    debug: line('debug'), trace: line('trace')};
  // RN replaces global.performance with its own class whose now() routes back through
  // nativePerformanceNow, so the monotonic clock must be the one captured above.
  g.__unikitNow = () => nativeTimers.now();
  g.__unikitWake = delay => send({wake: typeof delay === 'number' && Number.isFinite(delay) ? delay : -1});
  g.__unikitPost = json => send(json);
  g.__unikitService = message => send({service: message});
  g.__unikitOSVersion = params.get('os') || '';
  g.__unikitSystemVersion = params.get('os') || '';
  g.__unikitApiLevel = Number(params.get('api'));
  if (params.get('dark') === '1') g.__unikitDark = true;

  g.addEventListener('error', event => {
    g.__unikitLog('uncaught ' + format(event.error || event.message) + ' @ ' + event.filename + ':' + event.lineno);
  });
  g.addEventListener('unhandledrejection', event => {
    g.__unikitLog('unhandled rejection ' + format(event.reason));
  });

  let loaded = false;
  g.__unikitLoadApp = () => {
    if (loaded) throw new Error('App bundle already loaded');
    loaded = true;
    importScripts('/app.bundle.js');
  };
  g.addEventListener('message', event => {
    const message = event.data;
    if (typeof message === 'string') g.__unikitReceive(message);
    else if (message.tick) g.__unikitTick();
    else if (message.close) { g.__unikitServiceClose(); g.__unikitClose(); }
    else if (message.serviceResult !== undefined) g.__unikitServiceResult(String(message.serviceResult));
    else if (message.start) g.__unikitStart(message.start[0], message.start[1], message.start[2]);
  });

  // services.js must register its modules before the bridge's init.js installs __unikitModules.
  importScripts('/services.js');
  importScripts('/bridge.js');
  send({ready: true});
})();
