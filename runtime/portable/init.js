(() => {
  const factories = new Map();
  const timers = new Map();
  const frames = new Map();
  const idle = new Map();
  const reportFatal = globalThis.__unikitReportFatal;
  delete globalThis.__unikitReportFatal;
  const errorText = error => {
    if (error == null) return 'Unknown error';
    if (typeof error === 'string') return error;
    if (typeof error.message === 'string') return error.message;
    return String(error);
  };
  const errorStack = error => {
    if (!error || typeof error !== 'object') return '';
    const raw = error.extraData?.rawStack ?? error.stack;
    if (typeof raw === 'string') return raw;
    if (Array.isArray(raw)) return raw.map(frame => typeof frame === 'string' ? frame : `${frame.methodName ?? ''} (${frame.file ?? ''}:${frame.lineNumber ?? ''}:${frame.column ?? ''})`).join('\n');
    return raw == null ? '' : String(raw);
  };
  const fatal = error => {
    if (!reportFatal) return;
    const title = String(error?.name || error?.title || 'Fatal JS Error');
    reportFatal(title, errorText(error), errorStack(error));
  };
  if (reportFatal) {
    if (globalThis.RN$handleException === undefined) {
      globalThis.RN$handleException = (error, isFatal) => {
        if (!isFatal) return false;
        fatal(error);
        return true;
      };
    }
  }
  let dimensions, storage, id = 0, state = 'active';
  if (typeof globalThis.__openStorage === 'function') {
    Object.defineProperty(nativeModuleProxy, 'RNCAsyncStorage', {
      get() { return storage ??= __openStorage(); },
    });
    const storageCall = method => (...args) => new Promise((resolve, reject) => {
      nativeModuleProxy.RNCAsyncStorage[method](...args, (error, value) => {
        if (error) reject(new Error((Array.isArray(error) ? error[0] : error).message));
        else resolve(value);
      });
    });
    nativeModuleProxy.RNAsyncStorage = {
      legacy_multiGet: storageCall('multiGet'),
      legacy_multiSet: storageCall('multiSet'),
      legacy_multiRemove: storageCall('multiRemove'),
      legacy_getAllKeys: storageCall('getAllKeys'),
      legacy_clear: storageCall('clear'),
      async getValues(name, keys) {
        const rows = await storageCall('getNamed')(name, keys);
        return rows.map(([key, value]) => ({key, value}));
      },
      async setValues(name, entries) {
        await storageCall('setNamed')(name, entries.map(({key, value}) => [key, value]));
        return entries;
      },
      removeValues: storageCall('removeNamed'),
      getKeys: storageCall('keysNamed'),
      clearStorage: storageCall('clearNamed'),
    };
  }
  globalThis.__appState = next => {
    if (state === next) return;
    const focused = state === 'active';
    state = next;
    const events = factories.get('RCTDeviceEventEmitter')?.();
    events?.emit('appStateDidChange', {app_state: state});
    if (focused !== (state === 'active')) events?.emit('appStateFocusChange', !focused);
  };
  const osVersion = globalThis.__unikitOSVersion;
  const systemName = globalThis.__unikitSystemName ?? 'macOS';
  delete globalThis.__unikitSystemName;
  let systemScheme = globalThis.__unikitDark ? 'dark' : 'light';
  delete globalThis.__unikitOSVersion;
  delete globalThis.__unikitDark;
  let override;
  const getColorScheme = () => override ?? systemScheme;
  const updateScheme = (system, choice) => {
    const previous = getColorScheme();
    systemScheme = system;
    override = choice;
    const colorScheme = getColorScheme();
    if (previous !== colorScheme) factories.get('RCTDeviceEventEmitter')?.().emit('appearanceChanged', {colorScheme});
  };
  globalThis.__appearance = dark => updateScheme(dark ? 'dark' : 'light', override);
  let linkListeners = 0, initialURL = null;
  globalThis.__openURL = url => {
    if (linkListeners) factories.get('RCTDeviceEventEmitter')?.().emit('url', {url});
    else initialURL ??= url;
  };
  globalThis.RN$Bridgeless = true;
  globalThis.RN$registerCallableModule = (name, factory) => factories.set(name, factory);
  if (globalThis.__unikitAttachEmitter) {
    globalThis.__unikitAttachEmitter((name, data) => factories.get('RCTDeviceEventEmitter')?.().emit(name, data));
    delete globalThis.__unikitAttachEmitter;
  }
  const randomBase64 = globalThis.__unikitRandomBase64;
  delete globalThis.__unikitRandomBase64;
  if (globalThis.__unikitNumberFormat) {
    const create = globalThis.__unikitNumberFormat;
    delete globalThis.__unikitNumberFormat;
    const formats = new WeakMap();
    function numeric(value) {
      if (typeof value === 'bigint') return String(value);
      if (typeof value === 'string') {
        const decimal = value.trim();
        if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(decimal) && Number.isFinite(Number(decimal))) return decimal;
      }
      return +value;
    }
    function NumberFormat(locales, options = {}) {
      if (!new.target) return new NumberFormat(locales, options);
      const {locale} = new Intl.DateTimeFormat(locales).resolvedOptions();
      const {style = 'decimal', currencyDisplay = 'symbol', useGrouping = true} = options;
      if (!['decimal', 'currency', 'percent'].includes(style)) throw new RangeError('Unsupported number style');
      const digits = (key, min, max, fallback) => {
        if (options[key] === undefined) return fallback;
        const value = Number(options[key]);
        if (!(value >= min && value <= max)) throw new RangeError(key);
        return Math.floor(value);
      };
      const minimumFractionDigits = digits('minimumFractionDigits', 0, 100);
      const maximumFractionDigits = digits('maximumFractionDigits', minimumFractionDigits ?? 0, 100);
      const resolved = {locale, style, useGrouping: Boolean(useGrouping), minimumFractionDigits, maximumFractionDigits,
        minimumIntegerDigits: digits('minimumIntegerDigits', 1, 21, 1)};
      if (style === 'currency') {
        if (options.currency === undefined) throw new TypeError('Missing currency');
        if (!/^[a-zA-Z]{3}$/.test(options.currency)) throw new RangeError('Invalid currency');
        if (!['symbol', 'name', 'code'].includes(currencyDisplay)) throw new RangeError('Unsupported currency display');
        resolved.currency = String(options.currency).toUpperCase();
        resolved.currencyDisplay = currencyDisplay;
      }
      const render = create(resolved);
      formats.set(this, {resolved, format: value => render(numeric(value), false), parts: value => render(numeric(value), true)});
    }
    Object.defineProperties(NumberFormat.prototype, {
      format: {get() { return formats.get(this).format; }, configurable: true},
      formatToParts: {value(value) { return formats.get(this).parts(value); }, configurable: true, writable: true},
      resolvedOptions: {value() { return {...formats.get(this).resolved}; }, configurable: true, writable: true},
      [Symbol.toStringTag]: {value: 'Intl.NumberFormat', configurable: true},
    });
    NumberFormat.supportedLocalesOf = Intl.DateTimeFormat.supportedLocalesOf;
    Intl.NumberFormat = NumberFormat;
    Number.prototype.toLocaleString = function(locales, options) {
      return new NumberFormat(locales, options).format(Number.prototype.valueOf.call(this));
    };
  }
  if (systemName === 'Linux' && globalThis.__unikitNative?.invokeTyped) {
    const bridge = globalThis.__unikitNative;
    nativeModuleProxy.Clipboard ??= {
      async getString() { return bridge.invokeTyped('clipboardRead', {}).text; },
      setString(text) { bridge.invokeTyped('clipboardWrite', {text}); },
    };
  }
  let autoApp = false, windowInsets;
  globalThis.__unikitLink = (adapters, explicitApp) => {
    delete globalThis.__unikitLink;
    autoApp = !explicitApp;
    if (adapters.includes('IntlLocalize')) {
      const navigator = globalThis.navigator ??= {};
      const language = Intl.DateTimeFormat().resolvedOptions().locale;
      if (!navigator.language) navigator.language = language;
      if (!navigator.languages?.length) navigator.languages = [navigator.language];
    }
    if (adapters.includes('RNGetRandomValues')) {
      const fill = globalThis.crypto?.getRandomValues?.bind(globalThis.crypto);
      nativeModuleProxy.RNGetRandomValues = {getRandomBase64(size) {
        if (!Number.isSafeInteger(size) || size < 0 || size > 65536) throw new RangeError('Invalid random byte count');
        if (randomBase64) {
          const data = randomBase64(size);
          if (typeof data !== 'string') throw new Error('System random source unavailable');
          return data;
        }
        if (!fill) throw new Error('System random source unavailable');
        const bytes = fill(new Uint8Array(size));
        let raw = '';
        for (let i = 0; i < size; i += 4096) raw += String.fromCharCode(...bytes.subarray(i, i + 4096));
        return btoa(raw);
      }};
    }
    if (adapters.includes('RNCSafeAreaContext')) {
      const insets = windowInsets;
      const {width, height, scale} = dimensions.windowPhysicalPixels;
      const frame = {x: 0, y: 0, width: width / scale, height: height / scale};
      const initialWindowMetrics = {frame, insets, verticalCornerAdaptedInsets: insets, horizontalCornerAdaptedInsets: insets};
      nativeModuleProxy.RNCSafeAreaContext = {getConstants: () => ({initialWindowMetrics})};
    }
    if (adapters.includes('RNCClipboard') && nativeModuleProxy.Clipboard) {
      const clipboard = nativeModuleProxy.Clipboard;
      function unsupported() { throw new Error('Clipboard change subscriptions are unavailable on this host'); }
      nativeModuleProxy.RNCClipboard = {
        ...clipboard,
        async hasString() { return (await clipboard.getString()).length > 0; },
        setListener: unsupported, removeListener: unsupported, addListener: unsupported, removeListeners: unsupported,
      };
    }
  };
  globalThis.__unikitAppName = app => {
    const keys = globalThis.RN$AppRegistry.getAppKeys?.().filter(key => key !== 'LogBox') ?? [];
    return autoApp && !keys.includes(app) && keys.length === 1 ? keys[0] : app;
  };
  globalThis.__unikitRunApplication = app => {
    globalThis.RN$AppRegistry.runApplication(__unikitAppName(app), {rootTag: 1, initialProps: {}}, 1);
  };
  if (globalThis.__unikitAnimate) {
    const send = globalThis.__unikitAnimate;
    delete globalThis.__unikitAnimate;
    const animations = new Map(), queries = new Map(), scrolls = new Map();
    let batch, query = 0, listeners = 0;
    const enqueue = (...op) => batch ? batch.push(op) : send([op]);
    const animated = {
      startOperationBatch() { batch ??= []; },
      finishOperationBatch() {
        const ops = batch;
        batch = undefined;
        if (ops?.length) send(ops);
      },
      startAnimatingNode(id, tag, config, callback) {
        animations.set(id, callback);
        enqueue('startAnimatingNode', id, tag, config);
      },
      getValue(tag, callback) {
        queries.set(++query, callback);
        enqueue('getValue', tag, query);
      },
      addListener(name) { if (name === 'onAnimatedValueUpdate') listeners++; },
      removeListeners(count) { listeners = Math.max(0, listeners - count); },
      addAnimatedEventToView(view, name, mapping) {
        const tag = mapping.animatedValueTag;
        const path = mapping.nativeEventPath.join('.');
        const axis = ['contentOffset.x', 'contentOffset.y'].indexOf(path);
        if (name !== 'onScroll' || axis < 0) {
          globalThis.console?.warn(`Unsupported Clay animated event: ${name}.${path}`);
          return;
        }
        const key = `${view}:${tag}`;
        scrolls.get(key)?.detach();
        scrolls.set(key, nativeFabricUIManager.attachScrollValue(view, {setValue: value => enqueue('setAnimatedNodeValue', tag, value)}, axis));
      },
      removeAnimatedEventFromView(view, name, tag) {
        const key = `${view}:${tag}`;
        scrolls.get(key)?.detach();
        scrolls.delete(key);
      },
    };
    for (const op of ['createAnimatedNode', 'updateAnimatedNodeConfig', 'connectAnimatedNodes', 'disconnectAnimatedNodes',
      'startListeningToAnimatedNodeValue', 'stopListeningToAnimatedNodeValue', 'stopAnimation', 'setAnimatedNodeValue',
      'setAnimatedNodeOffset', 'flattenAnimatedNodeOffset', 'extractAnimatedNodeOffset', 'connectAnimatedNodeToView',
      'disconnectAnimatedNodeFromView', 'restoreDefaultValues', 'dropAnimatedNode']) {
      animated[op] = (...args) => enqueue(op, ...args);
    }
    nativeModuleProxy.NativeAnimatedModule = animated;
    globalThis.__unikitAnimatedEvents = events => {
      for (const event of events) {
        if (event.tag != null) {
          if (listeners || nativeModuleProxy.PlatformConstants.getConstants().systemName === 'Android') {
            factories.get('RCTDeviceEventEmitter')?.().emit('onAnimatedValueUpdate', event);
          }
          continue;
        }
        const callbacks = event.query != null ? queries : animations;
        const key = event.query ?? event.id;
        const callback = callbacks.get(key);
        callbacks.delete(key);
        callback?.(event.query != null ? event.value : event);
      }
    };
  }
  globalThis.__windowSize = (width, height, scale, insets) => {
    windowInsets = insets ?? {top: 0, left: 0, right: 0, bottom: 0};
    const size = {width: width * scale, height: height * scale, scale, fontScale: 1};
    dimensions = {windowPhysicalPixels: size, screenPhysicalPixels: size};
    factories.get('RCTDeviceEventEmitter')?.().emit('didUpdateDimensions', dimensions);
  };
  Object.assign(nativeModuleProxy, {
    NativePerformanceCxx: {now: nativePerformanceNow},
    PlatformConstants: {getConstants: () => ({
      reactNativeVersion: {major: 0, minor: 89, patch: 1, prerelease: null},
      osVersion, systemName, interfaceIdiom: 'mac', forceTouchAvailable: false, isTesting: false,
    })},
    Appearance: {
      getColorScheme,
      setColorScheme(choice) {
        if (choice === 'auto' || choice === 'unspecified') choice = undefined;
        if (choice != null && choice !== 'light' && choice !== 'dark') throw new Error('Invalid color scheme');
        updateScheme(systemScheme, choice);
      },
      addListener() {}, removeListeners() {},
    },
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
      getHeight: callback => callback({height: 0}),
      setStyle() {}, setHidden() {}, addListener() {}, removeListeners() {},
    },
    ExceptionsManager: {
      reportFatalException(message, stack) {
        if (reportFatal) fatal({name: 'Fatal JS Error', message, stack});
        else throw new Error(message);
      },
      reportSoftException(message) { globalThis.console?.warn(message); },
      reportException(error) {
        if (error?.isFatal === false) return;
        if (reportFatal) fatal(error);
        else throw new Error(error?.message ?? error);
      },
    },
  });
  if (globalThis.__unikitModules) {
    for (const [name, module] of Object.entries(globalThis.__unikitModules)) {
      if (name in nativeModuleProxy) throw new Error(`Native module already registered: ${name}`);
      nativeModuleProxy[name] = module;
    }
    delete globalThis.__unikitModules;
  }
  const blobs = globalThis.__unikitBlobs;
  if (blobs) {
    delete globalThis.__unikitBlobs;
    let pending;
    globalThis.__blobCollectorProvider = id => {
      if (pending?.id !== id) throw new Error('Unknown Blob');
      const {collector} = pending;
      pending = undefined;
      return collector;
    };
    const socket = nativeModuleProxy.WebSocketModule;
    nativeModuleProxy.BlobModule = {
      getConstants: () => ({BLOB_URI_SCHEME: null, BLOB_URI_HOST: null}),
      addNetworkingHandler() {},
      createFromParts(parts, id) { pending = {id, collector: blobs.create(parts).__collector}; },
      release(id) { if (pending?.id === id) pending = undefined; },
      addWebSocketHandler(id) { socket.setBlobHandler(id, true); },
      removeWebSocketHandler(id) { socket.setBlobHandler(id, false); },
      sendOverSocket(data, id) { socket.sendBinary(blobs.read(data, null), id); },
    };
    nativeModuleProxy.FileReaderModule = {
      async readAsText(data, encoding) { return blobs.read(data, encoding || 'utf-8'); },
      async readAsDataURL(data) {
        const type = data.type && !/[,\r\n]/.test(data.type) ? data.type : 'application/octet-stream';
        return `data:${type};base64,${blobs.read(data, null)}`;
      },
    };
    globalThis.__unikitSetupFetch = () => {
      if (typeof globalThis.Blob?.prototype?.close !== 'function') return;
      delete globalThis.__unikitSetupFetch;
      const NativeBlob = globalThis.Blob;
      NativeBlob.prototype.text = async function() { return blobs.read(this.data, 'utf-8'); };
      NativeBlob.prototype.arrayBuffer = function() {
        return new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(reader.error);
          reader.readAsArrayBuffer(this);
        });
      };
      globalThis.Blob = new Proxy(NativeBlob, {
        construct(target, [parts = [], options], newTarget) {
          const normalized = parts.map(part => {
            if (ArrayBuffer.isView(part)) part = part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength);
            if (!(part instanceof ArrayBuffer)) return part;
            return Object.assign(Object.create(target.prototype), {data: blobs.create([{type: 'bytes', data: part}])});
          });
          return Reflect.construct(target, [normalized, options], newTarget);
        },
      });
      const append = FormData.prototype.append;
      const getAll = FormData.prototype.getAll;
      const sources = new WeakMap();
      FormData.prototype.append = function(key, value, filename) {
        if (value instanceof NativeBlob) {
          const part = {blob: value.data, name: filename ?? value.name ?? 'blob', type: value.type || 'application/octet-stream'};
          sources.set(part, value);
          value = part;
        }
        append.call(this, key, value);
      };
      FormData.prototype.getAll = function(key) {
        return getAll.call(this, key).map(part => sources.get(part) ?? part);
      };
    };
  }
  const wake = globalThis.__unikitScheduleFrame;
  delete globalThis.__unikitScheduleFrame;
  let deadline = Infinity;
  let animation = false;
  function arm() {
    if (!wake || deadline === null) return;
    let next = Infinity;
    if (frames.size || idle.size) next = 0;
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
  nativeModuleProxy.NativeIdleCallbacksCxx ??= {
    requestIdleCallback(callback, options) {
      if (typeof callback !== 'function') throw new TypeError('Expected idle callback');
      const timeout = Number(options?.timeout);
      const expires = timeout > 0 ? nativePerformanceNow() + timeout : Infinity;
      idle.set(++id, {callback, expires});
      arm();
      return id;
    },
    cancelIdleCallback(key) { if (idle.delete(key)) arm(); },
  };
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
    const end = now + 8;
    for (const [key, task] of idle) {
      if (key > limit) break;
      const current = nativePerformanceNow();
      const didTimeout = current >= task.expires;
      if (!didTimeout && current >= end) continue;
      idle.delete(key);
      task.callback({didTimeout, timeRemaining: () => didTimeout ? 0 : Math.max(0, end - nativePerformanceNow())});
    }
    deadline = undefined;
    arm();
  };
})();
