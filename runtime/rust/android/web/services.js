(function () {
  'use strict';
  const g = globalThis;
  const MAX_TEXT = 4096, MAX_SHARE = 128 * 1024, MAX_SUBJECT = 500, MAX_TITLE = 200;
  const MAX_CLIPBOARD = 128 * 1024, MAX_PULSES = 64, MAX_PULSE = 10000, MAX_PATTERN = 30000;
  const MAX_PENDING = 32;
  const GRAVITY = new Set([0, 17, 48, 80]);
  const EVENTS = new Set(['touchExplorationDidChange']);
  const modules = {};
  const pending = new Map();
  let nextId = 0, closed = false, emit;
  g.__unikitAttachEmitter = emitter => { emit = emitter; };
  g.__unikitModules = modules;

  const text = (value, max, name) => {
    if (typeof value !== 'string') throw new TypeError(name + ' must be a string');
    if (value.length > max) throw new RangeError(name + ' exceeds ' + max + ' characters');
    return value;
  };
  const integer = (value, min, max, name) => {
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new RangeError(name + ' must be an integer between ' + min + ' and ' + max);
    }
    return value;
  };
  const request = (op, args) => new Promise((resolve, reject) => {
    if (closed || pending.size >= MAX_PENDING) return reject(new Error('UniKit ' + op + ' is unavailable'));
    const id = ++nextId;
    pending.set(id, {resolve, reject});
    try { g.__unikitService({id, op, args}); } catch (error) { pending.delete(id); reject(error); }
  });
  const fire = (op, args) => { if (!closed) g.__unikitService({id: 0, op, args}); };
  const offsets = (x, y) => [integer(x, -1000000, 1000000, 'xOffset'), integer(y, -1000000, 1000000, 'yOffset')];
  const wave = (pattern, repeat) => {
    if (!Array.isArray(pattern) || pattern.length < 1 || pattern.length > MAX_PULSES) {
      throw new RangeError('pattern needs 1 to ' + MAX_PULSES + ' timings');
    }
    pattern.forEach(value => integer(value, 0, MAX_PULSE, 'pattern timing'));
    if (pattern.reduce((sum, value) => sum + value, 0) > MAX_PATTERN) {
      throw new RangeError('pattern exceeds ' + MAX_PATTERN + ' ms');
    }
    return {pattern, repeat: integer(repeat, -1, pattern.length - 1, 'repeat')};
  };
  const toast = (message, duration, gravity, xOffset, yOffset) => {
    if (!GRAVITY.has(gravity)) throw new RangeError('gravity must be TOP, CENTER or BOTTOM');
    const [x, y] = offsets(xOffset, yOffset);
    fire('toast', {message: text(message, MAX_TEXT, 'message'), duration: integer(duration, 0, 1, 'duration'),
      gravity, x, y});
  };
  const query = (name, onSuccess, timeout) => {
    if (typeof onSuccess !== 'function') throw new TypeError('onSuccess must be a function');
    const args = timeout === undefined ? {query: name} : {query: name, timeout};
    return request('accessibilityQuery', args).then(value => { onSuccess(value); },
      () => { onSuccess(name === 'timeout' ? timeout : false); });
  };

  Object.assign(modules, {
    ToastAndroid: {
      getConstants: () => ({SHORT: 0, LONG: 1, TOP: 48, BOTTOM: 80, CENTER: 17}),
      show(message, duration) { toast(message, duration, 0, 0, 0); },
      showWithGravity(message, duration, gravity) { toast(message, duration, gravity, 0, 0); },
      showWithGravityAndOffset(message, duration, gravity, xOffset, yOffset) { toast(message, duration, gravity, xOffset, yOffset); },
    },
    Vibration: {
      getConstants: () => ({}),
      vibrate(pattern) { fire('vibrate', wave(typeof pattern === 'number' ? [pattern] : pattern, -1)); },
      vibrateByPattern(pattern, repeat) { fire('vibrate', wave(pattern, repeat)); },
      cancel() { fire('vibrationCancel', {}); },
    },
    ShareModule: {
      getConstants: () => ({}),
      async share(content, dialogTitle) {
        if (!content || typeof content !== 'object') throw new TypeError('content must be an object');
        const message = text(content.message ?? '', MAX_SHARE, 'content.message');
        if (!message) throw new TypeError('content.message is required; a URL alone cannot be shared');
        const args = {message};
        if (content.title != null) args.subject = text(content.title, MAX_SUBJECT, 'content.title');
        if (dialogTitle != null) args.title = text(dialogTitle, MAX_TITLE, 'dialogTitle');
        return request('share', args);
      },
    },
    AccessibilityInfo: {
      isReduceMotionEnabled(onSuccess) { return query('reduceMotion', onSuccess); },
      isInvertColorsEnabled(onSuccess) { return query('invertColors', onSuccess); },
      isHighTextContrastEnabled(onSuccess) { return query('highTextContrast', onSuccess); },
      isTouchExplorationEnabled(onSuccess) { return query('touchExploration', onSuccess); },
      isAccessibilityServiceEnabled(onSuccess) { return query('service', onSuccess); },
      isGrayscaleEnabled(onSuccess) { return query('grayscale', onSuccess); },
      announceForAccessibility(announcement) { fire('announce', {message: text(announcement, MAX_TEXT, 'announcement')}); },
      getRecommendedTimeoutMillis(originalTimeout, onSuccess) {
        return query('timeout', onSuccess, integer(originalTimeout, 0, 2147483647, 'originalTimeout'));
      },
    },
    Clipboard: {
      getConstants: () => ({}),
      getString() { return request('clipboardGet', {}); },
      setString(content) { fire('clipboardSet', {value: text(content, MAX_CLIPBOARD, 'content')}); },
    },
  });

  g.__unikitServiceResult = json => {
    let message;
    try { message = JSON.parse(json); } catch (error) { return; }
    if (closed || !message || typeof message !== 'object') return;
    if (typeof message.event === 'string') {
      if (EVENTS.has(message.event) && typeof message.value === 'boolean') emit?.(message.event, message.value);
      return;
    }
    const job = pending.get(message.id);
    if (!job) return;
    pending.delete(message.id);
    if (message.ok === true) job.resolve(message.value);
    else job.reject(new Error(typeof message.error === 'string' ? message.error.slice(0, 200) : 'Android service failed'));
  };
  g.__unikitServiceClose = () => {
    closed = true;
    for (const job of pending.values()) job.reject(new Error('UniKit host closed'));
    pending.clear();
  };
})();
