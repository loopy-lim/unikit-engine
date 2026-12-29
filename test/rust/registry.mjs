import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {bundlePortableApp} from '../../src/portable-bundle.mjs';
import {project} from '../../src/project.mjs';
import {createSurface} from '../../src/rust.mjs';
import {clayTree} from '../../src/clay-tree.mjs';

const clay = process.argv.includes('--clay');

function specifications(rn) {
  const specs = new Map();
  let files = 0, declarations = 0;
  for (const base of ['Libraries', 'src']) {
    const dir = join(rn, base);
    for (const path of readdirSync(dir, {recursive: true}).sort()) {
      if (!path.endsWith('.js')) continue;
      const source = readFileSync(join(dir, path), 'utf8');
      const name = source.match(/TurboModuleRegistry\s*\.\s*get(?:Enforcing)?\s*<Spec>\s*\(\s*['"]([^'"]+)['"]/u)?.[1];
      if (!name) continue;
      files++;
      const body = source.match(/interface Spec extends TurboModule\s*\{([\s\S]*?)\r?\n\}/u)?.[1];
      assert.ok(body, `Unrecognized RN specification: ${path}`);
      const members = [...body.matchAll(/^  (?:readonly )?(\w+)(\??):/gm)];
      declarations += members.length;
      assert.ok(members.length, `No members for ${name}`);
      if (specs.has(name) && path.endsWith('Android.js')) continue;
      specs.set(name, Object.fromEntries(members.map(([, key, optional]) => [key, !!optional])));
    }
  }
  assert.equal(files, 61, 'Review the spec scanner when upgrading RN 0.89.1');
  assert.equal(specs.size, 56);
  assert.equal(declarations, 431, 'Missing RN method declarations');
  return Object.fromEntries([...specs].sort(([a], [b]) => a.localeCompare(b)));
}

async function inventory(root) {
  for (const file of ['package.json', 'bun.lock']) copyFileSync(join('runtime/js', file), join(root, file));
  execFileSync('bun', ['install', '--ignore-scripts', '--frozen-lockfile'], {cwd: root});
  const specs = specifications(join(root, 'node_modules/react-native'));
  writeFileSync(join(root, 'specs.json'), JSON.stringify(specs));
  writeFileSync(join(root, 'app.json'), JSON.stringify({name: 'Registry'}));
  writeFileSync(join(root, 'babel.config.js'), "module.exports = {presets: ['module:@react-native/babel-preset']};\n");
  copyFileSync('test/rust/registry.js', join(root, 'index.js'));
  const code = readFileSync(await bundlePortableApp(project(root), root), 'utf8');
  const {promise, resolve, reject} = Promise.withResolvers();
  const timer = setTimeout(() => reject(new Error('RN registry did not render')), 10000);
  function visit(nodes) {
    for (const node of nodes) {
      if (node.kind === 'raw-text') resolve(node.attrs.text);
      else if (node.name === 'RCTRawText') resolve(node.props.text);
      else visit(node.children);
    }
  }
  const surface = createSurface('Registry', code, message => {
    if (message.type === 'commit') visit(message.tree);
  }, reject, {data: join(root, 'data'), mapTree: clay ? clayTree : undefined});
  try {
    surface.receive({type: 'size', width: 400, height: 600, scale: 1});
    return JSON.parse(await promise);
  } finally {
    clearTimeout(timer);
    await surface.close();
  }
}

const root = realpathSync(mkdtempSync(join(tmpdir(), 'unikit-registry-')));
try {
  const report = await inventory(root);
  const entries = Object.entries(report.modules);
  const absent = entries.filter(([, methods]) => methods == null);
  const partial = entries.filter(([, methods]) => methods && (methods.required.length || methods.optional.length));
  console.log(`RN exports: ${report.exports}; inaccessible: ${Object.keys(report.inaccessible).join(', ') || 'none'}`);
  console.log(`TurboModules: ${entries.length - absent.length}/${entries.length} registered; ${partial.length} incomplete signatures`);
  for (const [name, methods] of entries) {
    const missing = methods && [...methods.required, ...methods.optional.map(key => `${key}?`)];
    if (!missing) console.log(`${name}: absent`);
    else if (missing.length) console.log(`${name}: missing ${missing.join(', ')}`);
    else console.log(`${name}: present`);
  }
  assert.equal(report.exports, 99);
  assert.equal(entries.length, 56);
  if (process.argv.includes('--strict') && (absent.length || partial.length || Object.keys(report.inaccessible).length)) process.exitCode = 1;
} finally {
  rmSync(root, {recursive: true, force: true});
}
