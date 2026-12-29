export function createPerformance(now, queueTask, memory) {
  const MARK = 1, MEASURE = 2;
  const marks = new Map();
  const measures = new Map();
  const observers = new WeakMap();
  const registry = new Set();
  const runtimeStart = now();
  let origin;
  const raw = ({name, entryType, startTime, duration}) => ({name, entryType, startTime, duration});
  const buffers = type => type === MARK ? [marks] : type === MEASURE ? [measures] : [];
  function collect(target, type, name) {
    for (const buffer of type == null ? [marks, measures] : buffers(type)) {
      const groups = name === undefined ? buffer.values() : [buffer.get(name)];
      for (const group of groups) if (group) for (const entry of group) target.push(entry);
    }
  }
  function sorted(entries) {
    return entries.map((entry, index) => [entry, index])
      .sort((a, b) => a[0].startTime - b[0].startTime || a[0].duration - b[0].duration || a[1] - b[1])
      .map(([entry]) => raw(entry));
  }
  function deliver(state) {
    if (state.scheduled) return;
    state.scheduled = true;
    queueTask(() => state.callback());
  }
  function report(buffer, entry) {
    const group = buffer.get(entry.name);
    if (group) group.push(entry);
    else buffer.set(entry.name, [entry]);
    for (const handle of registry) {
      const state = observers.get(handle);
      if (!state.types.has(entry.entryType)) continue;
      state.buffer.push(entry);
      deliver(state);
    }
  }
  return {
    now,
    timeOrigin() {
      if (origin === undefined) origin = Date.now() - now();
      return origin;
    },
    reportMark: (name, startTime) => report(marks, {name, entryType: MARK, startTime, duration: 0}),
    reportMeasure: (name, startTime, duration) => report(measures, {name, entryType: MEASURE, startTime, duration}),
    getMarkTime(name) {
      const group = marks.get(name);
      return group ? group[group.length - 1].startTime : null;
    },
    clearMarks(name) {
      if (name == null) marks.clear();
      else marks.delete(name);
    },
    clearMeasures(name) {
      if (name == null) measures.clear();
      else measures.delete(name);
    },
    getEntries() {
      const entries = [];
      collect(entries, undefined, undefined);
      return sorted(entries);
    },
    getEntriesByType(type) {
      const entries = [];
      collect(entries, type, undefined);
      return sorted(entries);
    },
    getEntriesByName(name, type) {
      const entries = [];
      collect(entries, type, name);
      return sorted(entries);
    },
    createObserver(callback) {
      if (typeof callback !== 'function') throw new TypeError('Performance observer callback must be a function');
      const handle = {};
      observers.set(handle, {callback, types: new Set(), buffer: [], scheduled: false});
      return handle;
    },
    getDroppedEntriesCount: () => 0,
    observe(handle, options) {
      const state = observers.get(handle);
      if (!state) return;
      if (options.entryTypes != null) state.types = new Set(options.entryTypes);
      else if (options.type != null) {
        state.types.add(options.type);
        if (options.buffered) {
          collect(state.buffer, options.type, undefined);
          if (state.buffer.length) deliver(state);
        }
      }
      registry.add(handle);
    },
    disconnect(handle) {
      registry.delete(handle);
    },
    takeRecords(handle, sort) {
      const state = observers.get(handle);
      if (!state) return [];
      const records = state.buffer;
      state.buffer = [];
      state.scheduled = false;
      return sort ? sorted(records) : records.map(raw);
    },
    getSupportedPerformanceEntryTypes: () => [MARK, MEASURE],
    getEventCounts: () => [],
    getSimpleMemoryInfo() {
      const info = typeof memory === 'function' ? memory() : undefined;
      const result = {};
      if (info == null) return result;
      const fields = [['jsHeapSizeLimit'], ['totalJSHeapSize', 'hermes_heapSize'], ['usedJSHeapSize', 'hermes_allocatedBytes']];
      for (const [key, alias] of fields) {
        if (typeof info[key] !== 'number') continue;
        result[key] = info[key];
        if (alias) result[alias] = info[key];
      }
      return result;
    },
    getReactNativeStartupTiming: () => ({startTime: runtimeStart, initializeRuntimeStart: runtimeStart}),
    clearEventCountsForTesting: () => {},
  };
}
