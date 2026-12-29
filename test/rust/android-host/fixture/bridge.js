// Minimal stand-in for the RN bridge: two half-height clickable boxes, one timer, one blocked
// import. Exercises the host contract (start/loadApp/post/receive/wake/tick/log/close) without RN.
(function () {
  'use strict';
  const g = globalThis;
  // Fabric colours are ARGB ints; 0xff alpha means opaque.
  const RED = 0xffc02020, GREEN = 0xff20a020, BLUE = 0xff2040c0, PURPLE = 0xffa020c0, ORANGE = 0xfff0a000;
  const colors = [RED, BLUE];
  const hex = c => '#' + (c & 0xffffff).toString(16).padStart(6, '0');
  let revision = 0, started = false, closed = false, timer;

  function commit(reason) {
    g.__unikitLog(`fixture commit ${revision + 1} (${reason}) top=${hex(colors[0])} bottom=${hex(colors[1])}`);
    g.__unikitPost(JSON.stringify({type: 'commit', revision: ++revision, tree: colors.map((color, i) => ({
      tag: 2 + i * 2, name: 'RCTView', props: {flex: 1, onClick: true, backgroundColor: color}, children: [],
    }))}));
  }

  g.__unikitStart = (width, height, scale) => {
    if (started || closed) throw new Error('fixture already started');
    started = true;
    g.__unikitLog(`fixture start ${width}x${height}@${scale} bundle=${g.fixtureLoaded}`);
    g.__unikitLoadApp();
    commit('start');
    timer = 2500;
    g.__unikitWake(timer);
  };
  g.__unikitTick = () => {
    if (timer === undefined || closed) return;
    timer = undefined;
    colors[1] = ORANGE;
    g.__unikitLog('fixture timer fired at ' + Math.round(g.__unikitNow()));
    commit('timer');
  };
  g.__unikitReceive = json => {
    if (closed) return;
    const event = JSON.parse(json);
    switch (event.type) {
      case 'layout':
        g.__unikitLog(`fixture layout ${event.revision} boxes=${event.boxes.length}`);
        break;
      case 'size':
        g.__unikitLog(`fixture size ${event.width}x${event.height}@${event.scale}`);
        commit('size');
        break;
      case 'click':
        if (event.tag === 2) colors[0] = colors[0] === RED ? GREEN : RED;
        else colors[1] = colors[1] === BLUE ? PURPLE : BLUE;
        commit('click ' + event.tag);
        break;
      case 'appearance': break;
      case 'focus':
        g.__unikitLog('fixture focus ' + event.active);
        break;
      default:
        throw new Error('unexpected fixture event ' + event.type);
    }
  };
  g.__unikitClose = () => {
    closed = true;
    timer = undefined;
    g.__unikitWake(-1);
    g.__unikitLog('fixture closed');
  };
  try {
    importScripts('/not-allowed.js');
    g.__unikitLog('fixture import UNEXPECTEDLY allowed');
  } catch (error) {
    g.__unikitLog('fixture import blocked: ' + error);
  }
})();
