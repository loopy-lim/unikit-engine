import {randomBytes} from 'node:crypto';
import {rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const budget = 32 * 1024 * 1024;
const maxInlineBytes = 4 * 1024 * 1024;
const remote = uri => typeof uri === 'string' && uri.length <= 8192 && /^https?:\/\//.test(uri);
const inlineData = uri => typeof uri === 'string' && uri.length <= 6 * 1024 * 1024 && /^data:image\/(?:png|jpeg);base64,(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=|[A-Za-z0-9+/]{4})$/.test(uri);
const emptyHeaders = Object.create(null);

function decodeInlineImage(uri) {
  if (!inlineData(uri)) return null;
  const comma = uri.indexOf(',');
  let raw;
  try {
    raw = atob(uri.slice(comma + 1));
  } catch {
    return null;
  }
  if (!raw.length || raw.length > maxInlineBytes) return null;
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; ++i) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function normalizeHeaders(input) {
  if (input == null) return emptyHeaders;
  if (typeof input !== 'object' || Array.isArray(input)) return null;
  const headers = Object.create(null);
  for (const [key, value] of Object.entries(input)) {
    const lower = key.toLowerCase();
    if (typeof value !== 'string' || lower in headers) return null;
    headers[lower] = value;
  }
  return headers;
}

export function createImages(root, download, measure, redraw, fail) {
  return imagePipeline(root && {
    kind: 'disk',
    save(bytes) {
      const token = randomBytes(16).toString('hex');
      writeFileSync(join(root, token), bytes, {mode: 0o600, flag: 'wx'});
      return token;
    },
    remove: token => rmSync(join(root, token), {force: true}),
  }, download, measure, redraw, fail);
}

export function imageSource() {
  return `(() => {
    const budget = ${budget}, maxInlineBytes = ${maxInlineBytes}, remote = ${remote}, inlineData = ${inlineData}, emptyHeaders = Object.create(null);
    ${normalizeHeaders}
    ${decodeInlineImage}
    return ${imagePipeline};
  })()`;
}

function imagePipeline(store, download, measure, redraw, fail) {
  const entries = new Map();
  let closed = false, used = 0, active = 0;
  const queue = [];
  let mounted = new Set();
  function release(entry) {
    if (!entry?.token) return;
    used -= entry.length;
    store.remove(entry.token);
    entry.token = undefined;
    entry.length = 0;
  }
  function remove(key) {
    const entry = entries.get(key);
    entries.delete(key);
    release(entry);
  }
  function cancel(entry) {
    if (!entry || entry.cancelled) return;
    entry.cancelled = true;
    if (entries.get(entry.key) === entry) entries.delete(entry.key);
    entry.waiter?.cancel();
    entry.controller.abort();
    release(entry);
  }
  function reserve(bytes, limit) {
    for (const [key, value] of entries) {
      if (used + bytes <= budget && entries.size <= limit) break;
      if (!mounted.has(key) && value.done) remove(key);
    }
    return used + bytes <= budget && entries.size <= limit;
  }
  function keyFor(uri, headers) {
    return JSON.stringify([uri, Object.entries(headers).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))]);
  }
  function load(uri, headers) {
    if (closed || !store || !remote(uri)) return null;
    const normalized = normalizeHeaders(headers);
    if (!normalized) return null;
    const key = keyFor(uri, normalized);
    const existing = entries.get(key);
    if (existing) {
      entries.delete(key);
      entries.set(key, existing);
      return existing;
    }
    if (!reserve(0, 127)) return null;
    const entry = {key, done: false, waiters: 0, cancelled: false, controller: new AbortController()};
    entries.set(key, entry);
    entry.ready = (async () => {
      let acquired = false;
      if (active >= 4) {
        const waiter = {
          cancel() {
            const index = queue.indexOf(waiter);
            if (index !== -1) queue.splice(index, 1);
            waiter.resolve(false);
          },
        };
        acquired = await new Promise(resolve => {
          waiter.resolve = resolve;
          entry.waiter = waiter;
          queue.push(waiter);
        });
        entry.waiter = undefined;
      } else {
        active++;
        acquired = true;
      }
      try {
        if (!acquired || closed || entry.cancelled) return null;
        const bytes = await download(uri, normalized, entry.controller.signal);
        if (closed || entry.cancelled || !bytes?.length || !reserve(bytes.length, 128)) return null;
        const token = store.save(bytes);
        entry.token = token;
        entry.length = bytes.length;
        used += bytes.length;
        const local = `unikit-image:${token}`;
        const size = await measure(local, store.kind === 'memory' ? bytes : undefined);
        if (!closed && !entry.cancelled && size) {
          entry.local = local;
          return size;
        }
        release(entry);
        return null;
      } catch {
        release(entry);
        return null;
      } finally {
        if (acquired) {
          if (queue.length) queue.shift().resolve(true);
          else active--;
        }
        entry.done = true;
        if (!closed && !entry.cancelled && entries.get(key) === entry) {
          if (mounted.has(key)) {
            try { redraw(); } catch (error) { fail(error); }
          } else if (!entry.local) remove(key);
        }
      }
    })();
    return entry;
  }
  function loadInline(uri) {
    if (closed || !store || !inlineData(uri)) return null;
    const key = keyFor(uri, emptyHeaders);
    const existing = entries.get(key);
    if (existing) {
      entries.delete(key);
      entries.set(key, existing);
      return existing;
    }
    const bytes = decodeInlineImage(uri);
    if (!bytes || !reserve(bytes.length, 127)) return null;
    const token = store.save(bytes);
    const local = `unikit-image:${token}`;
    const entry = {key, token, length: bytes.length, local, done: true, waiters: 0, cancelled: false, controller: new AbortController()};
    used += bytes.length;
    entries.set(key, entry);
    entry.ready = Promise.resolve(measure(local, store.kind === 'memory' ? bytes : undefined)).then(size => {
      if (closed || entry.cancelled || !size) {
        if (entries.get(key) === entry) remove(key);
        return null;
      }
      return size;
    }).catch(() => {
      if (entries.get(key) === entry) remove(key);
      return null;
    });
    return entry;
  }
  async function size(uri, headers) {
    if (remote(uri)) {
      const entry = load(uri, headers);
      if (!entry) throw new Error('Unsupported or invalid image');
      entry.waiters++;
      try {
        const result = await entry.ready;
        if (!result) throw new Error('Unsupported or invalid image');
        return result;
      } finally {
        entry.waiters--;
      }
    }
    if (inlineData(uri) && !Object.keys(headers ?? {}).length) {
      const entry = loadInline(uri);
      if (!entry) throw new Error('Unsupported or invalid image');
      entry.waiters++;
      try {
        const result = await entry.ready;
        if (!result) throw new Error('Unsupported or invalid image');
        return result;
      } finally {
        entry.waiters--;
      }
    }
    const result = typeof uri === 'string' && uri.startsWith('file:///assets/') && !Object.keys(headers ?? {}).length && await measure(uri);
    if (!result) throw new Error('Unsupported or invalid image');
    return result;
  }
  async function prefetch(uri) {
    await size(uri);
    return true;
  }
  return {
    loader: {
      getConstants: () => ({}),
      getSize: uri => size(uri),
      async getSizeWithHeaders(uri, headers) {
        const [width, height] = await size(uri, headers);
        return {width, height};
      },
      prefetchImage: prefetch,
      prefetchImageWithMetadata: prefetch,
      async queryCache(uris) {
        return Object.fromEntries(uris.filter(uri => remote(uri) && entries.get(keyFor(uri, emptyHeaders))?.local).map(uri => [uri, store.kind]));
      },
    },
    prepare(tree) {
      const next = new Set(), waiting = new Set();
      function visit(nodes) {
        for (const node of nodes) {
          visit(node.children);
          const sources = node.props.source;
          if (node.name !== 'RCTImageView' || !Array.isArray(sources) || sources.length !== 1) continue;
          const source = sources[0];
          if (source?.body != null || (source?.method != null && source.method !== 'GET')) continue;
          if (inlineData(source?.uri) && !source.headers) {
            const entry = loadInline(source.uri);
            if (!entry) continue;
            next.add(entry.key);
            node.props = {...node.props, source: [{uri: entry.local}]};
            continue;
          }
          if (!remote(source?.uri)) continue;
          const entry = load(source.uri, source.headers);
          if (!entry) continue;
          next.add(entry.key);
          if (!entry.done) waiting.add(node.tag);
          node.props = {...node.props, source: [{uri: entry.local ?? ''}]};
        }
      }
      visit(tree);
      for (const key of mounted) {
        if (next.has(key)) continue;
        const old = entries.get(key);
        if (!old) continue;
        if (!old.done) {
          if (!old.waiters) cancel(old);
        } else if (!old.local) remove(key);
      }
      mounted = next;
      return waiting;
    },
    close() {
      closed = true;
      for (const entry of [...entries.values()]) {
        if (!entry.done) cancel(entry);
      }
    },
  };
}
