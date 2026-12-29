import React from 'react';
import {Appearance, AppRegistry, Image, Platform, Text, TurboModuleRegistry} from 'react-native';
import {origin, external, systemName} from './server';

function check(condition, step) {
  if (!condition) throw new Error(step);
}

function xhr(path, timeout = 0) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('GET', origin + path);
    request.timeout = timeout;
    request.onerror = () => reject(new Error('XHR failed: ' + path));
    request.ontimeout = () => resolve('timeout');
    request.onload = () => resolve(request.responseText);
    request.send();
  });
}

async function cookies() {
  const read = async (path, credentials) => (await fetch(origin + path, {credentials})).text();
  check(await read('/cookies') === 'session=private', 'default session');
  check(await read('/cookies', 'omit') === '', 'omit send');
  await read('/cookies/set', 'omit');
  check(await read('/cookies', 'include') === 'session=private', 'omit store');
  await read('/cookies/set', 'include');
  check(await read('/cookies') === 'session=updated', 'cookie update');
  check(await xhr('/private/read') === 'path=only; session=updated', 'cookie path');
  await read('/cookies/delete');
  check(await read('/cookies') === '', 'cookie expiry');
  const networking = TurboModuleRegistry.getEnforcing('Networking');
  const clear = () => new Promise(resolve => networking.clearCookies(resolve));
  check(await clear() && !(await clear()) && await xhr('/private/read') === '', 'clear cookies');
  check(await fetch(origin + '/blocked', {headers: {Cookie: 'manual=true'}}).then(() => false, () => true), 'manual cookie');
}

function readBlob(blob, method) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader[method](blob);
  });
}

async function uploads() {
  const binary = await (await fetch(origin + '/bytes')).blob();
  check(binary instanceof Blob && binary.size === 3 && binary.type === 'application/octet-stream', 'response Blob');
  check(await readBlob(binary, 'readAsDataURL') === 'data:application/octet-stream;base64,AID/', 'data URL');
  const copy = new Blob(['a', binary, new Uint8Array([4, 5, 6]).subarray(1)], {type: 'application/octet-stream'});
  binary.close();
  const slice = copy.slice(1, -1, copy.type);
  copy.close();
  check(new Uint8Array(await slice.arrayBuffer()).join(',') === '0,128,255,5', 'Blob slice');
  const uploaded = await fetch(origin + '/blob', {method: 'PUT', body: slice});
  check(uploaded.ok && await (await uploaded.blob()).text() === '한글 🚆', 'Blob upload');
  const received = await new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('GET', origin + '/text');
    request.responseType = 'blob';
    request.onload = () => resolve(request.response);
    request.onerror = () => reject(new Error('XHR Blob failed'));
    request.send();
  });
  check(await readBlob(received, 'readAsText') === '한글', 'XHR FileReader');
  const form = new FormData();
  form.append('tag', '하나');
  form.append('tag', 'two');
  form.append('file', slice, 'upload.bin');
  form.append('photo', {uri: 'data:image/png;base64,AAH/', name: 'a.png', type: 'image/png'});
  require('./sample.png');
  form.append('asset', {uri: 'file:///assets/sample.png', name: 'sample.png', type: 'image/png'});
  check(form.getAll('file')[0] === slice && form.getAll('tag').join(',') === '하나,two', 'FormData.getAll');
  for (const headers of [undefined, {'Content-Type': 'multipart/form-data'}]) {
    const result = await fetch(origin + '/form', {method: 'POST', headers, body: form});
    check(result.ok, 'multipart upload: ' + await result.text());
  }
  for (const [key, value] of [['field\r\nX-Test: injected', 'x'], ['file', {uri: 'file:///assets/%2e%2e/init.hbc'}],
    ['file', {uri: 'file:///etc/hosts'}], ['file', {uri: origin + '/blocked'}], ['text', 'a'.repeat(1048576)]]) {
    const bad = new FormData();
    bad.append(key, value);
    check(await fetch(origin + '/blocked', {method: 'POST', body: bad}).then(() => false, () => true), 'invalid form');
  }
}

async function run(setImage) {
  const version = systemName === 'Android' ? /^\d+(?:\.\d+)*$/ : /^\d+\.\d+/;
  check(Platform.constants.systemName === systemName && version.test(Platform.Version), `${systemName} version`);
  const system = Appearance.getColorScheme();
  const other = system === 'dark' ? 'light' : 'dark';
  const changes = [];
  const subscription = Appearance.addChangeListener(({colorScheme}) => changes.push(colorScheme));
  Appearance.setColorScheme(other);
  Appearance.setColorScheme('auto');
  subscription.remove();
  check(system && changes.join(',') === `${other},${system}` && Appearance.getColorScheme() === system, 'Appearance');
  const body = JSON.stringify({city: '서울역 🚆'});
  const response = await fetch(origin + '/echo', {method: 'POST', headers: {'Content-Type': 'application/json'}, body});
  check(response.ok && response.status === 201 && response.headers.get('x-result') === 'ok', 'status and headers');
  check(!response.headers.has('set-cookie') && response.url === origin + '/echo', 'cookies and URL');
  const copy = response.clone();
  check((await response.json()).city === '서울역 🚆' && response.bodyUsed, 'UTF-8 JSON');
  check(await copy.text() === body, 'clone');
  if (systemName === 'Android' || systemName === 'iOS') {
    const uri = origin + '/image';
    const {width, height} = await Image.getSizeWithHeaders(uri, {'X-Image': 'yes'});
    check(width === 1 && height === 1, 'remote image size');
    await new Promise((resolve, reject) => setImage({source: {uri, headers: {'x-image': 'yes'}},
      onLoad: resolve, onError: () => reject(new Error('mobile image load'))}));
  }
  await cookies();
  await uploads();
  const [missing, bytes, text] = await Promise.all([fetch(origin + '/missing'), fetch(origin + '/bytes'), xhr('/text')]);
  check(!missing.ok && missing.status === 404 && await missing.text() === 'not found', 'HTTP error');
  check(new Uint8Array(await bytes.arrayBuffer()).join(',') === '0,128,255', 'array buffer');
  check(text === '한글', 'XHR');
  const removed = await fetch(origin + '/delete', {method: 'DELETE'});
  check(removed.status === 204 && await removed.text() === '', 'DELETE');
  check(await fetch(origin + '/blocked', {headers: {Authorization: 'Bearer test'}}).then(() => false, () => true), 'HTTP credentials');
  check(await xhr('/slow', 120) === 'timeout', 'XHR timeout');
  const abort = new AbortController();
  const slow = fetch(origin + '/abort', {signal: abort.signal});
  setTimeout(() => abort.abort(), 120);
  check(await slow.then(() => false, error => error.name === 'AbortError'), 'abort');
  for (const url of [origin.replace('127.0.0.1', 'localhost') + '/blocked', origin + '/redirect', origin + '/oversize']) {
    check(await fetch(url).then(() => false, error => error instanceof TypeError), 'policy: ' + url);
  }
  await new Promise((resolve, reject) => {
    const ws = new WebSocket(origin.replace('http:', 'ws:') + '/socket');
    ws.binaryType = 'blob';
    ws.onopen = () => ws.send('안녕');
    ws.onmessage = event => {
      if (event.data === '안녕') ws.send(new Blob(['hello']));
      else if (event.data instanceof Blob) event.data.text().then(text => {
        if (text === 'hello') ws.close(1000);
        else reject(new Error('WebSocket Blob payload'));
      }, reject);
      else reject(new Error('WebSocket payload'));
    };
    ws.onerror = () => reject(new Error('WebSocket error'));
    ws.onclose = event => event.code === 1000 ? resolve() : reject(new Error('WebSocket close'));
  });
  if (external) {
    const result = await fetch(external, {headers: {Authorization: 'Bearer unikit-public-test'}});
    check(result.ok && (await result.text()).length > 0, 'HTTPS');
  }
  console.log('RN_NETWORK_OK');
  await fetch(origin + '/pending');
}

function App() {
  const [image, setImage] = React.useState(null);
  React.useEffect(() => { run(setImage).catch(error => { console.log('RN_NETWORK_FAILED', error.message, error.stack); }); }, []);
  return image ? <Image {...image} style={{width: 64, height: 64}} /> : <Text>Network</Text>;
}
AppRegistry.registerComponent('Network', () => App);
