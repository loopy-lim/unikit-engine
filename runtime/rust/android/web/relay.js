// Main-frame relay. The app never runs here: it only forwards between the worker and Java.
(function () {
  'use strict';
  const native = globalThis.__unikitNative;
  const report = text => { try { native.log(text); } catch (error) { /* Java bridge gone */ } };
  let worker;
  try {
    const query = new URLSearchParams({os: native.systemVersion(), dark: native.dark() ? '1' : '0'});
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
  };
  globalThis.__unikitDeliverStart = (width, height, scale) => worker.postMessage({start: [width, height, scale]});
  globalThis.__unikitDeliver = json => worker.postMessage(json);
  globalThis.__unikitDeliverTick = () => worker.postMessage({tick: 1});
  globalThis.__unikitDeliverClose = () => worker.postMessage({close: 1});
  report('relay: ready');
})();
