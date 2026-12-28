import assert from 'node:assert/strict';
import {dlopen} from 'node:ffi';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createContext, runInContext} from 'node:vm';

const work = process.argv[2];
const int = (...args) => ({arguments: args, return: 'int32'});
const {functions: commands} = dlopen(join(work, 'target/release/commands.dll'), {
  init_commands: {arguments: [], return: 'void'},
  fb_host_add: int('int32', 'buffer'),
});
const {functions: ui} = dlopen(join(work, 'window.dll'), {
  open_window: int(), resize: int('int32'), mount: int('buffer', 'int32'),
  matches: int('buffer', 'int32'), next_click: int('int32'), unmount: int(), close_window: int(),
});
const wide = text => Buffer.from(text + '\0', 'utf16le');
const js = createContext({
  addSeven(value) {
    const out = Buffer.alloc(4);
    assert.equal(commands.fb_host_add(value, out), 0);
    return out.readInt32LE();
  },
  mount(text, padding) {
    assert.equal(text === null ? ui.unmount() : ui.mount(wide(text), padding), 1);
  },
});
commands.init_commands();
assert.equal(ui.open_window(), 1);
for (const filename of ['test/counter/host.js', join(work, 'app/app.bundle.js')]) {
  runInContext(readFileSync(filename, 'utf8'), js, {filename});
}
js.startCounter();
assert.equal(ui.matches(wide('Result: 28'), 320), 1);
if (process.argv[3] === '--show') {
  for (;;) {
    const click = ui.next_click(1);
    if (!click) break;
    assert.equal(click, 1);
    js.pressCounter();
  }
} else {
  assert.equal(ui.resize(480), 1);
  assert.equal(ui.matches(wide('Result: 28'), 480), 1);
  for (const title of ['Result: 35', 'Result: 42']) {
    assert.equal(ui.next_click(0), 1);
    js.pressCounter();
    assert.equal(ui.matches(wide(title), 480), 1);
  }
  console.log('WIN32_RESIZE RN_FABRIC_JS RUST_COMMAND 28 -> 35 -> 42 OK');
}
js.stopCounter();
assert.equal(ui.close_window(), 1);
console.log('UNMOUNT OK');
