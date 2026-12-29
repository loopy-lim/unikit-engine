// Main-frame relay. The app never runs here: it only forwards between the worker and Java.
(function () {
  'use strict';
  const native = globalThis.__unikitNative;
  const report = text => { try { native.log(text); } catch (error) { /* Java bridge gone */ } };
  // The worker runs app code, so each OS service request is rebuilt here from checked fields
  // and Java checks the same bounds again. Side-effecting calls are also rate limited.
  const text = (value, max) => typeof value === 'string' && value.length <= max ? value : null;
  const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max ? value : null;
  const member = (values, value) => values.includes(value) ? value : null;
  const optional = (value, max) => value === undefined ? undefined : text(value, max);
  const pattern = value => Array.isArray(value) && value.length >= 1 && value.length <= 64
      && value.every(v => Number.isInteger(v) && v >= 0 && v <= 10000) && value.reduce((sum, v) => sum + v, 0) <= 30000;
  const SERVICES = {
    toast: a => ({message: text(a.message, 4096), duration: member([0, 1], a.duration),
      gravity: member([0, 17, 48, 80], a.gravity), x: integer(a.x, -1000000, 1000000), y: integer(a.y, -1000000, 1000000)}),
    vibrate: a => pattern(a.pattern) && Number.isInteger(a.repeat) && a.repeat >= -1 && a.repeat < a.pattern.length
      ? {pattern: a.pattern, repeat: a.repeat} : null,
    vibrationCancel: () => ({}),
    share: a => ({message: text(a.message, 131072)?.length ? a.message : null, subject: optional(a.subject, 500),
      title: optional(a.title, 200)}),
    accessibilityQuery: a => ({query: member(['reduceMotion', 'touchExploration', 'highTextContrast', 'invertColors',
      'grayscale', 'service', 'timeout'], a.query), timeout: a.timeout === undefined ? undefined : integer(a.timeout, 0, 2147483647)}),
    announce: a => ({message: text(a.message, 4096)}),
    clipboardGet: () => ({}),
    clipboardSet: a => ({value: text(a.value, 131072)}),
  };
  const EFFECTS = new Set(['toast', 'vibrate', 'share', 'announce']);
  let effects = [];
  function serviceArgs(op, args) {
    if (typeof op !== 'string' || !Object.prototype.hasOwnProperty.call(SERVICES, op)) return null;
    const build = SERVICES[op];
    if (!build || !args || typeof args !== 'object') return null;
    let checked;
    try { checked = build(args); } catch (error) { return null; }
    if (!checked) return null;
    const out = {};
    for (const [key, value] of Object.entries(checked)) {
      if (value === undefined) continue;
      if (value === null) return null;
      out[key] = value;
    }
    return out;
  }
  function forward(service) {
    if (!service || typeof service !== 'object' || !Number.isInteger(service.id) || service.id < 0 || service.id > 2147483647) return;
    const op = service.op;
    const refuse = () => {
      if (service.id) worker.postMessage({serviceResult: JSON.stringify({id: service.id, ok: false, error: 'Android service refused'})});
    };
    const args = serviceArgs(op, service.args);
    if (!args) {
      report('relay: refused service');
      return refuse();
    }
    if (EFFECTS.has(op)) {
      const now = Date.now();
      effects = effects.filter(at => now - at < 10000);
      if (effects.length >= 30) {
        report('relay: service rate limit ' + op);
        return refuse();
      }
      effects.push(now);
    }
    try { native.service(JSON.stringify({id: service.id, op, args})); } catch (error) { report('relay: service failed ' + op); refuse(); }
  }
  let worker;
  try {
    const query = new URLSearchParams({os: native.systemVersion(), api: String(native.apiLevel()), dark: native.dark() ? '1' : '0'});
    worker = new Worker('/worker.js?' + query);
  } catch (error) {
    report('relay: cannot start worker ' + (error && error.stack || error));
    return;
  }
  worker.onerror = event => {
    report('relay: worker error ' + event.message + ' @ ' + event.filename + ':' + event.lineno);
    event.preventDefault();
  };
  worker.onmessage = event => {
    const message = event.data;
    if (typeof message === 'string') native.post(message);
    else if (message.log !== undefined) report(message.log);
    else if (message.wake !== undefined) native.wake(message.wake);
    else if (message.ready) native.ready();
    else if (message.service !== undefined) forward(message.service);
  };
  globalThis.__unikitDeliverStart = (width, height, scale) => worker.postMessage({start: [width, height, scale]});
  globalThis.__unikitDeliver = json => worker.postMessage(json);
  globalThis.__unikitDeliverTick = () => worker.postMessage({tick: 1});
  globalThis.__unikitDeliverClose = () => worker.postMessage({close: 1});
  globalThis.__unikitDeliverService = json => worker.postMessage({serviceResult: json});
  report('relay: ready');
})();
