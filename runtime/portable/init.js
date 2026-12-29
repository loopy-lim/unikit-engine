(() => {
  const factories = new Map();
  const timers = new Map();
  const frames = new Map();
  let dimensions, storage, id = 0, state = 'active';
  Object.defineProperty(nativeModuleProxy, 'RNCAsyncStorage', {
    get() { return storage ??= __openStorage(); },
  });
  globalThis.__appState = next => {
    if (state === next) return;
    const focused = state === 'active';
    state = next;
    const events = factories.get('RCTDeviceEventEmitter')?.();
    events?.emit('appStateDidChange', {app_state: state});
    if (focused !== (state === 'active')) events?.emit('appStateFocusChange', !focused);
  };
  let linkListeners = 0, initialURL = null;
  globalThis.__openURL = url => {
    if (linkListeners) factories.get('RCTDeviceEventEmitter')?.().emit('url', {url});
    else initialURL ??= url;
  };
  globalThis.RN$Bridgeless = true;
  globalThis.RN$registerCallableModule = (name, factory) => factories.set(name, factory);
  globalThis.__windowSize = (width, height, scale) => {
    const size = {width: width * scale, height: height * scale, scale, fontScale: 1};
    dimensions = {windowPhysicalPixels: size, screenPhysicalPixels: size};
    factories.get('RCTDeviceEventEmitter')?.().emit('didUpdateDimensions', dimensions);
  };
  Object.assign(nativeModuleProxy, {
    NativePerformanceCxx: {now: nativePerformanceNow},
    PlatformConstants: {getConstants: () => ({reactNativeVersion: {major: 0, minor: 89, patch: 1}})},
    DeviceInfo: {getConstants: () => ({Dimensions: dimensions})},
    AppState: {
      getConstants: () => ({initialAppState: state}),
      getCurrentAppState: callback => callback({app_state: state}),
      addListener() {}, removeListeners() {},
    },
    LinkingManager: {
      async getInitialURL() { return initialURL; },
      addListener(name) {
        if (name !== 'url') throw new Error('Invalid link subscription');
        ++linkListeners;
      },
      removeListeners(count) {
        if (!Number.isInteger(count) || count < 0 || count > linkListeners) throw new Error('Invalid link count');
        linkListeners -= count;
      },
    },
    KeyboardObserver: {addListener() {}, removeListeners() {}},
    SourceCode: {getConstants: () => ({scriptURL: 'file:///app.bundle.js'})},
    ImageLoader: {
      async getSize(uri) {
        const size = await new Promise(resolve => __imageSize(uri, resolve));
        if (!size) throw new Error('Unsupported or invalid image');
        return size;
      },
    },
    StatusBarManager: {
      getConstants: () => ({HEIGHT: 0}), getVerticalBarEdge: () => 'top',
      setStyle() {}, setHidden() {}, addListener() {}, removeListeners() {},
    },
    ExceptionsManager: {reportException(error) { throw new Error(error.message); }},
  });
  if (globalThis.__unikitModules) {
    for (const [name, module] of Object.entries(globalThis.__unikitModules)) {
      if (name in nativeModuleProxy) throw new Error(`Native module already registered: ${name}`);
      nativeModuleProxy[name] = module;
    }
    delete globalThis.__unikitModules;
  }
  const wake = globalThis.__unikitScheduleFrame;
  delete globalThis.__unikitScheduleFrame;
  let deadline = Infinity;
  let animation = false;
  function arm() {
    if (!wake || deadline === null) return;
    let next = Infinity;
    if (frames.size) next = 0;
    else for (const timer of timers.values()) next = Math.min(next, timer.due);
    const requested = frames.size > 0;
    if (deadline === next && animation === requested) return;
    deadline = next;
    animation = requested;
    wake(next - nativePerformanceNow(), animation);
  }
  const schedule = (callback, delay, args, repeat) => {
    delay = Math.max(0, Number(delay) || 0);
    const due = nativePerformanceNow() + delay;
    timers.set(++id, {callback, args, delay, repeat, due});
    if (due < deadline) arm();
    return id;
  };
  globalThis.setTimeout = (fn, delay, ...args) => schedule(fn, delay, args, false);
  globalThis.setInterval = (fn, delay, ...args) => schedule(fn, delay, args, true);
  globalThis.clearInterval = globalThis.clearTimeout = key => { if (timers.delete(key)) arm(); };
  globalThis.requestAnimationFrame = fn => { frames.set(++id, fn); arm(); return id; };
  globalThis.cancelAnimationFrame = key => { if (frames.delete(key)) arm(); };
  globalThis.__frame = now => {
    deadline = null;
    const limit = id;
    for (const [key, t] of timers) {
      if (key > limit) break;
      if (now < t.due) continue;
      if (t.repeat) t.due = now + t.delay;
      else timers.delete(key);
      t.callback(...t.args);
    }
    for (const [key, fn] of frames) {
      if (key > limit) break;
      frames.delete(key);
      fn(now);
    }
    deadline = undefined;
    arm();
  };
})();
