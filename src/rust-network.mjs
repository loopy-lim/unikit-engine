import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';

const MB = 1024 * 1024;
function requireValid(ok) {
  if (!ok) throw new Error('Invalid network data');
}

function blobStore() {
  const values = new WeakMap();
  function bytes(data) {
    const source = values.get(data.__collector);
    const {offset, size} = data;
    requireValid(source && Number.isSafeInteger(offset) && Number.isSafeInteger(size) &&
      offset >= 0 && size >= 0 && offset + size <= source.length);
    return source.subarray(offset, offset + size);
  }
  function receive(buffer, type = '') {
    requireValid(buffer.length <= 4 * MB);
    const collector = {};
    values.set(collector, buffer);
    return {__collector: collector, blobId: randomUUID(), offset: 0, size: buffer.length, type};
  }
  return {
    bytes, receive,
    create(parts) {
      let length = 0;
      const chunks = parts.map(({type, data}) => {
        const chunk = type === 'blob' ? bytes(data) : type === 'bytes' ? Buffer.from(new Uint8Array(data)) : Buffer.from(data, 'utf8');
        length += chunk.length;
        requireValid(length <= 4 * MB);
        return chunk;
      });
      return receive(Buffer.concat(chunks, length));
    },
    read(data, encoding) {
      return encoding === null ? bytes(data).toString('base64') : new TextDecoder(encoding).decode(bytes(data));
    },
  };
}

function multipart(fields, blobs, headers) {
  requireValid(Array.isArray(fields) && fields.length > 0 && fields.length <= 128);
  const boundary = `unikit-${randomUUID()}`;
  const parts = [];
  let length = 0;
  function push(chunk) {
    length += chunk.length;
    requireValid(length <= MB);
    parts.push(chunk.toString('base64'));
  }
  for (const field of fields) {
    const name = field.fieldName;
    const partHeaders = headerMap(field.headers ?? {});
    const disposition = partHeaders['content-disposition'];
    const type = partHeaders['content-type'] ?? '';
    requireValid(typeof name === 'string' && typeof disposition === 'string' && typeof type === 'string' &&
      disposition.length <= 4096 && type.length <= 256 && !/[\x00-\x1f\x7f]/.test(disposition + type) &&
      /^form-data; name="[^"]*"(?:; filename="[^"]*")?$/.test(disposition) &&
      disposition.startsWith(`form-data; name="${name}"`));
    push(Buffer.from(`--${boundary}\r\nContent-Disposition: ${disposition}\r\n${type ? `Content-Type: ${type}\r\n` : ''}\r\n`));
    requireValid(['string', 'blob', 'uri'].filter(key => field[key] !== undefined).length === 1);
    if (typeof field.string === 'string') push(Buffer.from(field.string));
    else if (field.blob) push(blobs.bytes(field.blob));
    else if (field.uri?.startsWith('file:///assets/')) {
      requireValid(field.uri.length <= 4096);
      parts.push({asset: field.uri});
    } else {
      requireValid(typeof field.uri === 'string' && field.uri.startsWith('data:') && field.uri.length <= 3 * MB);
      const comma = field.uri.indexOf(',');
      requireValid(comma >= 5 && comma <= 4096);
      const content = decodeURIComponent(field.uri.slice(comma + 1));
      if (field.uri.slice(0, comma).endsWith(';base64')) {
        const buffer = Buffer.from(content, 'base64');
        requireValid(buffer.toString('base64') === content);
        push(buffer);
      } else push(Buffer.from(content));
    }
    push(Buffer.from('\r\n'));
  }
  push(Buffer.from(`--${boundary}--\r\n`));
  headers['content-type'] = `multipart/form-data; boundary=${boundary}`;
  return {parts, base64: true};
}

function headerMap(input = {}) {
  requireValid(input !== null && typeof input === 'object' && !Array.isArray(input));
  const headers = Object.create(null);
  for (const [key, value] of Object.entries(input)) {
    const lower = key.toLowerCase();
    requireValid(typeof value === 'string' && !(lower in headers));
    headers[lower] = value;
  }
  return headers;
}

function request(query, id, blobs) {
  const {url, method, data, timeout, responseType, incrementalUpdates, withCredentials} = query;
  requireValid(typeof url === 'string' && typeof method === 'string' && Number.isFinite(timeout) && timeout >= 0 && timeout <= 60000);
  requireValid(['blob', 'base64', 'text'].includes(responseType));
  requireValid(data !== null && typeof data === 'object' && !Array.isArray(data));
  const headers = headerMap(query.headers ?? {});
  const keys = Object.keys(data).filter(key => key !== 'trackingName');
  requireValid(!keys.length || (keys.length === 1 && ['POST', 'PUT', 'PATCH'].includes(method)));
  let payload = {};
  switch (keys[0]) {
    case 'blob':
      payload = {body: blobs.bytes(data.blob).toString('base64'), base64: true};
      if (data.blob.type) headers['content-type'] ??= data.blob.type;
      break;
    case 'formData': payload = multipart(data.formData, blobs, headers); break;
    case 'string': case 'base64':
      requireValid(typeof data[keys[0]] === 'string');
      payload = {body: data[keys[0]], base64: keys[0] === 'base64'};
      break;
    case undefined: break;
    default: throw new Error('Unsupported request body');
  }
  return {op: 'request', id, method, url, headers, ...payload, timeout: Math.ceil(timeout),
    binary: responseType !== 'text', incremental: incrementalUpdates, credentials: withCredentials};
}

export function networkSource() {
  return `({Buffer, TextDecoder, randomUUID}) => (post, queueMicrotask) => {
    const MB = ${MB};
    ${requireValid}
    ${blobStore}
    ${multipart}
    ${headerMap}
    ${request}
    return (${createNetwork})(undefined, undefined, undefined, post);
  }`;
}

export function createNetwork(binary, assets, onError = error => { throw error; }, post) {
  let worker, workerLines, emit, closing, stopped = false, next = 0;
  const jobs = new Map();
  const sockets = new Map();
  const children = new Set();
  const blobs = blobStore();
  function terminate(child) {
    child.stdin.destroy();
    child.stdout.destroy();
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
    child.kill();
    if (process.platform === 'win32') return;
    const force = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, 1000);
    force.unref();
    child.once('close', () => clearTimeout(force));
  }
  function receive(event) {
    const {id, kind, text, status, headers, loaded, total} = event;
    const job = jobs.get(id);
    if (!job || stopped) return;
    if (job.image) {
      if (kind === 'headers') job.ok = status >= 200 && status < 300;
      else if (kind === 'data' && job.ok) job.bytes = Buffer.from(text, 'base64');
      else if (kind !== 'data') {
        jobs.delete(id);
        job.image(kind === 'done' ? job.bytes : null);
      }
      return;
    }
    if (job.clear) {
      jobs.delete(id);
      job.clear(!!event.changed);
      return;
    }
    if (job.socket !== undefined) {
      const socket = job.socket;
      if (job.state === 'failed') {
        if (!event.local) return;
        jobs.delete(id);
        if (sockets.get(socket) === id) sockets.delete(socket);
        emit?.('websocketFailed', {id: socket, message: 'WebSocket failed'});
        return;
      }
      if (kind === 'open') {
        if (job.state !== 'connecting') return;
        job.state = 'open';
        emit?.('websocketOpen', {id: socket, protocol: text});
        return;
      }
      if (kind === 'closed') {
        jobs.delete(id);
        if (sockets.get(socket) === id) sockets.delete(socket);
        emit?.('websocketClosed', {id: socket, code: status, reason: text, clean: true});
        return;
      }
      if (kind === 'error') {
        jobs.delete(id);
        if (sockets.get(socket) === id) sockets.delete(socket);
        emit?.('websocketFailed', {id: socket, message: 'WebSocket failed'});
        return;
      }
      if (job.state !== 'open') return;
      const blob = kind === 'binary' && job.blob;
      emit?.('websocketMessage', {id: socket, type: blob ? 'blob' : kind,
        data: blob ? blobs.receive(Buffer.from(text, 'base64')) : text});
      return;
    }
    switch (kind) {
      case 'headers': {
        const contentType = headers?.['content-type']
          ?? Object.entries(headers ?? {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1]
          ?? '';
        job.type = contentType;
        emit?.('didReceiveNetworkResponse', [id, status, headers, text]);
        break;
      }
      case 'data': emit?.('didReceiveNetworkData', [id, job.blob ? blobs.receive(Buffer.from(text, 'base64'), job.type) : text]); break;
      case 'chunk': emit?.('didReceiveNetworkIncrementalData', [id, text, loaded, total]); break;
      case 'progress': emit?.('didReceiveNetworkDataProgress', [id, loaded, total]); break;
      default:
        jobs.delete(id);
        emit?.('didCompleteNetworkResponse', [id, kind === 'done' ? null : 'Network request failed', kind === 'timeout']);
    }
  }
  function fail(id) {
    queueMicrotask(() => {
      try { receive({kind: 'error', id, local: true}); } catch (error) { onError(error); }
    });
  }
  function abort(id) {
    if (stopped || (!post && (!worker || worker.stdin.destroyed))) return;
    try { send({op: 'abort', id}); } catch {}
  }
  function rejectSocket(id) {
    const job = jobs.get(id);
    if (!job || job.state === 'failed') return;
    job.state = 'failed';
    if (job.started) {
      job.started = false;
      abort(id);
    }
    fail(id);
  }
  function send(m) {
    if (stopped) return;
    const line = JSON.stringify(m) + '\n';
    requireValid(Buffer.byteLength(line) <= 8 * MB - (post ? 32 : 0));
    if (post) return post(m);
    if (!worker) {
      const child = spawn(binary, assets ? [assets] : [], {stdio: ['pipe', 'pipe', 'inherit']});
      const lines = createInterface({input: child.stdout});
      worker = child;
      workerLines = lines;
      let settled = false;
      const done = new Promise(resolve => {
        const finish = () => {
          if (settled) return;
          settled = true;
          children.delete(done);
          resolve();
        };
        child.once('close', finish);
        child.once('error', () => { if (!child.pid) finish(); });
      });
      children.add(done);
      const failed = () => {
        if (worker !== child) return;
        worker = undefined;
        workerLines = undefined;
        lines.close();
        terminate(child);
        for (const [id, job] of jobs) {
          if (job.socket !== undefined) job.state = 'failed';
          fail(id);
        }
      };
      child.on('error', failed);
      child.on('close', failed);
      child.stdin.on('error', failed);
      lines.on('line', line => {
        if (worker !== child) return;
        try { receive(JSON.parse(line)); } catch (error) { onError(error); }
      });
    }
    requireValid(m.op === 'abort' || worker.stdin.writableLength < 16 * MB);
    worker.stdin.write(line);
  }
  function write(socket, op, body = '', code) {
    const id = sockets.get(socket);
    const job = jobs.get(id);
    if (!job || job.state === 'closing' || job.state === 'failed') return;
    if (job.state !== 'open') {
      if (op === 'close') rejectSocket(id);
      return;
    }
    if (op === 'close') {
      if (typeof code !== 'number' || !Number.isInteger(code) || (code !== 1000 && (code < 3000 || code > 4999))
          || typeof body !== 'string' || Buffer.byteLength(body) > 123) {
        rejectSocket(id);
        return;
      }
      job.state = 'closing';
    } else if (typeof body !== 'string') {
      rejectSocket(id);
      return;
    }
    try { send(op === 'close' ? {id, op, body, code} : {id, op, body}); }
    catch { rejectSocket(id); }
  }
  const events = {addListener() {}, removeListeners() {}};
  const modules = {
    Networking: {
      ...events,
      sendRequest(query, callback) {
        const id = ++next;
        const job = {blob: query?.responseType === 'blob', started: false};
        jobs.set(id, job);
        try {
          callback(id);
        } catch (error) {
          jobs.delete(id);
          throw error;
        }
        if (!jobs.has(id)) return;
        if (stopped) {
          jobs.delete(id);
          return;
        }
        try {
          send(request(query, id, blobs));
          job.started = true;
        } catch { fail(id); }
      },
      abortRequest(id) {
        const job = jobs.get(id);
        if (!job) return;
        jobs.delete(id);
        if (job.started) abort(id);
      },
      clearCookies(clear) {
        const id = ++next;
        jobs.set(id, {clear});
        try { send({op: 'clear', id}); } catch { fail(id); }
      },
    },
    WebSocketModule: {
      ...events,
      connect(url, protocols, options, socket) {
        if (stopped) return;
        const id = ++next;
        const job = {socket, state: 'connecting', started: false, blob: false};
        sockets.set(socket, id);
        jobs.set(id, job);
        try {
          requireValid(typeof url === 'string' && (protocols == null || (Array.isArray(protocols) && protocols.every(v => typeof v === 'string'))));
          requireValid(options == null || (typeof options === 'object' && !Array.isArray(options)));
          send({op: 'connect', id, url, protocols: protocols ?? undefined, headers: headerMap(options?.headers ?? {})});
          job.started = true;
        } catch { rejectSocket(id); }
      },
      send: (body, socket) => write(socket, 'text', body),
      sendBinary: (body, socket) => write(socket, 'binary', body),
      close: (code, reason, socket) => write(socket, 'close', reason ?? '', code),
      ping: socket => write(socket, 'ping'),
      setBlobHandler(socket, enabled) {
        const job = jobs.get(sockets.get(socket));
        if (job) job.blob = !!enabled;
      },
    },
  };
  return {
    receive, active: () => jobs.size > 0,
    globals: {__unikitModules: modules, __unikitBlobs: blobs, __unikitAttachEmitter(fn) { emit = fn; }},
    download(url, headers, signal) {
      return new Promise(image => {
        if (stopped || signal?.aborted) return image(null);
        const id = ++next;
        const onAbort = () => {
          const job = jobs.get(id);
          if (!job) return;
          jobs.delete(id);
          if (job.started) abort(id);
          image(null);
        };
        const finish = bytes => {
          signal?.removeEventListener('abort', onAbort);
          image(bytes);
        };
        const job = {image: finish, started: false};
        jobs.set(id, job);
        signal?.addEventListener('abort', onAbort, {once: true});
        try {
          send({op: 'request', id, url, method: 'GET', credentials: false, binary: true, headers: headerMap(headers ?? {}), timeout: 15000});
          job.started = true;
        } catch { fail(id); }
      });
    },
    close() {
      stopped = true;
      for (const job of jobs.values()) job.image?.(null);
      jobs.clear();
      sockets.clear();
      const current = worker;
      const currentLines = workerLines;
      worker = undefined;
      workerLines = undefined;
      currentLines?.close();
      if (current) terminate(current);
      return closing ??= Promise.all([...children]).then(() => {});
    },
  };
}
