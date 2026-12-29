import assert from 'node:assert/strict';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {clayTree as mapTree} from '../../src/clay-tree.mjs';
import {claySDK, CLAY_DIR} from '../../src/clay-sdk.mjs';
import {createSurface, rustHost} from '../../src/rust.mjs';
import {checkAnimations} from './animated.mjs';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'unikit-clay-')));
const isolated = realpathSync(mkdtempSync(join(tmpdir(), 'unikit-relocated-')));
const output = join(root, 'built');
const comparison = process.platform === 'linux' ? ['--standalone'] : [];
const cli = (...args) => execFileSync(process.execPath, ['bin/unikit-engine.mjs', args[0], root, '--app', 'Counter', ...comparison, ...args.slice(1)], {encoding: 'utf8', timeout: 120000});

async function run(dir, binaries, port) {
  const imageRoot = mkdtempSync(join(root, 'images-'));
  const {library, icu} = claySDK(binaries);
  const child = spawn(rustHost('unikit-clay', binaries), ['Counter', join(dir, 'assets'), '--hidden'], {
    env: {...process.env, UNIKIT_CLAY_LIBRARY: library, UNIKIT_CLAY_ICU: icu, UNIKIT_IMAGE_CACHE: imageRoot}, stdio: ['pipe', 'pipe', 'inherit'],
  });
  const exit = new Promise(resolve => child.once('exit', (...result) => resolve(result)));
  const timeout = setTimeout(() => child.kill(), 30000);
  const write = message => child.stdin.write(JSON.stringify(message) + '\n');
  let latest, failure, click = false, checkedImage = false, stage = 0, retries = 0;
  const code = `globalThis.imageURL = 'http://127.0.0.1:${port}/sample.png';\n` + readFileSync(join(dir, 'app.bundle.js'), 'utf8');
  const copies = [];
  const clipboard = {setString: text => copies.push(text), getString: () => '서울🚆'};
  const surface = createSurface('Counter', code, message => {
    if (message.type === 'commit') latest = message;
    if (process.env.UNIKIT_CLAY_TRACE && message.type === 'inputCommand') console.error('RN:', message);
    write(message);
  }, error => { failure = error; child.stdin.end(); }, {mapTree, imageRoot, clipboard});
  let sampling = false, imageY, inputY, blurred = false, submitted = false;
  const sample = () => {
    sampling = true;
    if (stage === 6) write({type: 'sample', x: 220, y: inputY});
    else write({type: 'sample', x: stage === 3 ? 30 : 50, y: stage === 2 ? 155 : stage === 3 ? imageY : 75});
  };
  try {
    for await (const line of createInterface({input: child.stdout})) {
      const event = JSON.parse(line);
      if (process.env.UNIKIT_CLAY_TRACE) console.error('Clay:', line.slice(0, 800));
      if (event.type === 'sample') {
        const expected = stage === 6 ? 0xfac856 : [0x167353, 0x2350ba, 0x227755, 0][stage];
        if (event.pixel !== expected && retries++ < 100) { await delay(20); sample(); continue; }
        assert.equal(event.pixel, expected, `Clay framebuffer stage ${stage}`);
        retries = 0;
        sampling = false;
        if (++stage === 1) write({type: 'click', x: 50, y: 75});
        else if (stage === 2 || stage === 3) sample();
        else if (stage === 4) write({type: 'resize', width: 560, height: 480});
        else if (stage === 7) write({type: 'key', key: 'Backspace'});
        continue;
      }
      if (event.type === 'click') click = true;
      if (event.type === 'input' && event.name === 'topFocus' && stage === 5) {
        stage++;
        write({type: 'ime', commit: '한글🚆'});
      }
      if (event.type === 'input' && stage === 8 && event.name === 'topSelectionChange' &&
          event.payload.selection.start === 0 && event.payload.selection.end === 2) {
        stage++;
        write({type: 'key', key: 'c', meta: true});
        write({type: 'key', key: 'x', meta: true});
      }
      const tree = JSON.stringify(latest?.tree);
      surface.receive(event);
      if (stage === 11) {
        if (event.name === 'topBlur') {
          assert.equal(event.payload.text, '서울🚆');
          blurred = true;
        }
        if (event.type === 'layout' && tree.includes('Submitted 서울🚆"')) submitted = true;
        if (blurred && submitted) {
          stage++;
          child.stdin.end();
        }
        continue;
      }
      if (event.type !== 'layout' || sampling) continue;
      imageY = event.boxes.find(([, , , w, h]) => w === 32 && h === 32)[2] + 10;
      if (event.images.some(([, w, h]) => w === 1 && h === 1)) checkedImage = true;
      if (stage === 0 && tree.includes('Count 0 width 800') && tree.includes('Downloaded')) {
        assert.ok(event.boxes.some(([, x, y, w, h]) => x === 20 && y === 20 && w === 220 && h === 80));
        sample();
      } else if (stage === 1 && tree.includes('Count 1 width 800') && tree.includes('Offset 120')) {
        assert.ok(tree.includes('</script> 한글 😄 mouse:30:55:true:released'), tree.slice(-600));
        sample();
      } else if (stage === 4 && tree.includes('Count 1 width 560')) {
        const [, x, y] = event.boxes.find(([, , , w, h]) => w === 240 && h === 44);
        stage++;
        inputY = y + 20;
        write({type: 'click', x: x + 10, y: inputY});
      } else if (stage === 6 && tree.includes('Typed 한글🚆')) {
        sample();
      } else if (stage === 7 && tree.includes('Typed 한글"')) {
        stage++;
        write({type: 'key', key: 'a', meta: true});
      } else if (stage === 9 && tree.includes('Typed "')) {
        assert.deepEqual(copies, ['한글', '한글']);
        stage++;
        write({type: 'key', key: 'v', meta: true});
      } else if (stage === 10 && tree.includes('Typed 서울🚆')) {
        stage++;
        write({type: 'key', key: 'Enter'});
      }
    }
    if (failure) throw failure;
    assert.deepEqual(await exit, [0, null], `Clay stopped at ${stage}`);
    assert.ok(click && checkedImage);
    assert.equal(stage, 12);
  } finally {
    clearTimeout(timeout);
    child.kill();
    await surface.close();
  }
}

try {
  for (const name of ['package.json', 'bun.lock']) copyFileSync(`runtime/js/${name}`, join(root, name));
  execFileSync('bun', ['install', '--ignore-scripts', '--frozen-lockfile'], {cwd: root});
  writeFileSync(join(root, 'babel.config.js'), "module.exports = {presets: ['module:@react-native/babel-preset']};\n");
  writeFileSync(join(root, 'sample.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  copyFileSync('test/clay/app.js', join(root, 'index.js'));
  assert.equal(JSON.parse(cli('doctor')).engine, 'clay');
  assert.equal(JSON.parse(cli('doctor', '--engine', 'clay')).engine, 'clay');
  cli('build', '--output', output);
  const reject = (args, pattern) => {
    const result = spawnSync(process.execPath, ['bin/unikit-engine.mjs', args[0], root, '--app', 'Counter', ...args.slice(1)], {encoding: 'utf8', timeout: 10000});
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, pattern);
  };
  reject(['run', '--engine', 'rust', '--output', output], /Incompatible rendering engine/);
  if (process.platform !== 'darwin') {
    reject(['doctor', '--engine', 'clay', '--platform', 'ios'], /requires macOS/);
  } else if (process.arch !== 'arm64') {
    reject(['doctor', '--engine', 'clay', '--platform', 'ios', '--standalone'], /requires an Apple Silicon Mac/);
  }
  reject(['doctor', '--engine', 'clay', '--platform', 'android'], /--app is only available with --standalone/);
  if (!existsSync('.build/clay-mobile-sdk/android-arm64')) {
    reject(['doctor', '--engine', 'clay', '--platform', 'android', '--standalone'], /Missing Android Clay SDK/);
  }
  const requests = [];
  const server = createServer((req, res) => {
    requests.push([req.url, req.headers['x-clay'], req.headers.cookie]);
    res.writeHead(200, {'content-type': 'image/png'}).end(readFileSync(join(root, 'sample.png')));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const {port} = server.address();
  process.env.UNIKIT_DESKTOP_XHR_LOOPBACK_PORT = String(port);
  try {
    await run(output, CLAY_DIR, port);
    assert.deepEqual(requests, [['/sample.png', 'yes', undefined]]);
  } finally {
    server.closeAllConnections();
    server.close();
    delete process.env.UNIKIT_DESKTOP_XHR_LOOPBACK_PORT;
  }
  console.log('Clay: RN layout, press, state change, scroll, local and remote images, frame colors, resize, controlled input, UTF-16 delete, clipboard shortcuts, submit and shutdown passed');
  writeFileSync(join(root, 'index.js'), `
    import React from 'react';
    import {Animated, AppRegistry, Easing} from 'react-native';
    function Counter() {
      const value = React.useRef(new Animated.Value(0)).current;
      React.useEffect(() => {
        Animated.timing(value, {toValue: 1, duration: 600, easing: Easing.linear, useNativeDriver: true}).start();
      }, [value]);
      const translateX = value.interpolate({inputRange: [0, 1], outputRange: [0, 40]});
      return <Animated.View style={{width: 90, height: 50, backgroundColor: 'black', opacity: value, transform: [{translateX}]}} />;
    }
    AppRegistry.registerComponent('Counter', () => Counter);
  `);
  const animation = join(root, 'animation');
  cli('build', '--output', animation);
  await checkAnimations(animation);
  writeFileSync(join(root, 'index.js'), `
    import React from 'react';
    import {AppRegistry, Image, TurboModuleRegistry, View} from 'react-native';
    const storage = TurboModuleRegistry.getEnforcing('RNCAsyncStorage');
    let measured = false, saved = false, inserted = false, visible = false, resized = false;
    const loaded = new Set();
    function ready() {
      if (!measured || !inserted || !visible || !resized || loaded.size !== 70 || saved) return;
      saved = true;
      storage.multiGet(['station'], (error, entries) => {
        if (error) throw new Error('storage read failed');
        const previous = entries[0][1];
        storage.multiSet([['station', '서울🚆']], error => {
          if (error) throw new Error('storage write failed');
          console.log('CLAY_GRID_OK:' + previous);
        });
      });
      if (${process.platform === 'win32'}) setTimeout(() => { throw new Error('CLAY_MEASURE_OK'); }, 20);
    }
    function check({nativeEvent: {layout}}) {
      if (layout.width !== 172 || layout.height !== 81) throw new Error('Unexpected Clay size');
      measured = true;
      ready();
    }
    function Grid() {
      const ref = React.useRef(null);
      const [show, setShow] = React.useState(false);
      React.useLayoutEffect(() => {
        const target = ref.current;
        const resize = new ResizeObserver(([entry]) => {
          resized = entry.target === target && entry.contentRect.width === 172 && entry.borderBoxSize[0].blockSize === 81;
          ready();
        });
        const intersection = new IntersectionObserver(([entry]) => {
          visible = entry.target === target && entry.isIntersecting && entry.intersectionRatio === 1;
          ready();
        });
        const mutations = new MutationObserver(records => {
          inserted = records.some(r => r.target === target && r.addedNodes.length === 70);
          ready();
        });
        resize.observe(target);
        intersection.observe(target);
        mutations.observe(target, {childList: true});
        setShow(true);
        return () => { resize.disconnect(); intersection.disconnect(); mutations.disconnect(); };
      }, []);
      return <View ref={ref} style={{width: 172, height: 81, flexDirection: 'row', flexWrap: 'wrap'}} onLayout={check}>
        {show && Array.from({length: 70}, (_, i) => <Image key={i} source={require('./sample.png')} style={{width: 10, height: 10}}
          onLoad={() => { loaded.add(i); ready(); }} onError={() => { throw new Error('image failed: ' + i); }} />)}
      </View>;
    }
    AppRegistry.registerComponent('Counter', () => Grid);
  `);
  const packaged = join(root, 'Clay App'), moved = join(isolated, 'Moved App');
  const env = {...process.env, XDG_DATA_HOME: join(isolated, 'data')};
  cli('package', '--id', 'dev.unikit.claytest', '--output', packaged);
  renameSync(packaged, moved);
  writeFileSync(join(root, 'index.js'), 'throw new Error("unexpected rebundle");');
  assert.equal(JSON.parse(readFileSync(join(moved, 'runtime.json'))).engine, 'clay');
  const installed = claySDK(CLAY_DIR), relocated = claySDK(moved);
  assert.equal(relocated.source, installed.source);
  assert.equal(relocated.sha256, installed.sha256);
  for (const binary of ['unikit-engine', 'unikit-desktop']) {
    assert.equal(existsSync(join(moved, process.platform === 'win32' ? `${binary}.exe` : binary)), false);
  }
  assert.ok(existsSync(join(moved, 'LYNX-LICENSE')) && existsSync(join(moved, 'LYNX-NOTICE')));
  if (process.platform === 'win32') {
    const portable = spawnSync(join(moved, 'node.exe'), [join(moved, 'src/rust-start.mjs')], {encoding: 'utf8', timeout: 30000, cwd: tmpdir(), env});
    assert.equal(portable.status, 1, portable.stderr);
    assert.match(portable.stderr, /CLAY_MEASURE_OK/);
  } else {
    for (const [file, args, signal, expected, previous] of [
      [join(moved, 'start'), [], 'SIGTERM', 143, null],
      [process.execPath, [join(process.cwd(), 'bin/unikit-engine.mjs'), 'run', root, '--app', 'Counter', ...comparison, '--output', moved], 'SIGINT', 130, '서울🚆'],
    ]) {
      const child = spawn(file, args, {cwd: tmpdir(), timeout: 30000, env});
      const closed = once(child, 'close');
      let log = '', ready = false;
      for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', text => {
        log += text;
        if (!ready && log.includes(`CLAY_GRID_OK:${previous}`)) {
          ready = true;
          child.kill(signal);
        }
      });
      assert.deepEqual(await closed, [expected, null], log);
      assert.ok(ready, log);
      assert.doesNotMatch(log, /Rust host exited|unexpected rebundle/);
      if (installed.source) assert.doesNotMatch(log, /destroyed thread host|Maybe leaked|unknown task/i);
    }
  }
  console.log('Clay: moved package observed resize, intersection and child insertion, loaded 70 images and restored storage');
} finally {
  rmSync(isolated, {recursive: true, force: true});
  rmSync(root, {recursive: true, force: true});
}
