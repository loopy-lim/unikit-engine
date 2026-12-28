import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, constants, copyFileSync, createReadStream, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { checkElf } from './project.mjs';
import { compile } from './runtime.mjs';

export function validPackageId(id) {
  return id.length <= 253 && id.includes('.') && id.split('.').every(part =>
    part.length <= 63 && /^[a-z0-9-]+$/.test(part) && !part.startsWith('-') && !part.endsWith('-'));
}

function stageRuntime(host, dir) {
  const runtime = dirname(host);
  const dynamic = execFileSync('/usr/bin/readelf', ['-d', host], { encoding: 'utf8', env: { LC_ALL: 'C' } });
  const libs = [...dynamic.matchAll(/\(NEEDED\).*\[(libstd-[a-f0-9]{16}\.so)\]/g)];
  if (libs.length !== 1 || !dynamic.includes('Library runpath: [$ORIGIN/host-lib]')) {
    throw new Error('Packaging needs a relocatable runtime: run bun run runtime:build');
  }
  if (!lstatSync(join(runtime, 'host-lib')).isDirectory()) throw new Error('Invalid runtime library directory');
  const std = join('host-lib', libs[0][1]);
  const checksums = readFileSync(join(runtime, 'runtime.sha256'), 'utf8');
  mkdirSync(join(dir, 'host-lib'));
  for (const [source, name] of [[host, 'rn-host'], [join(runtime, 'unikit-launcher'), 'start'], [join(runtime, std), std]]) {
    if (!lstatSync(source).isFile()) throw new Error('Invalid runtime input');
    copyFileSync(source, join(dir, name), constants.COPYFILE_EXCL);
    chmodSync(join(dir, name), name === std ? 0o644 : 0o755);
  }
  return { checksums, std };
}

async function inventory(dir) {
  const files = Object.create(null);
  const pending = [dir];
  while (pending.length) {
    const parent = pending.pop();
    for (const item of readdirSync(parent, { withFileTypes: true })) {
      const path = join(parent, item.name);
      if (item.isDirectory()) {
        pending.push(path);
        continue;
      }
      if (!item.isFile()) throw new Error('Unexpected package input');
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(path)) hash.update(chunk);
      files[relative(dir, path)] = hash.digest('hex');
    }
  }
  return files;
}

export async function packageApp(p, host, id, output, arch) {
  if (!validPackageId(id)) throw new Error('Invalid package ID');
  if (Buffer.byteLength(p.app) > 1024 || /\p{Cc}/u.test(p.app)) throw new Error('Invalid packaged app name');
  if (lstatSync(output, { throwIfNoEntry: false })) throw new Error('Package destination already exists');
  const dir = mkdtempSync(join(dirname(output), '.unikit-package-'));
  try {
    const { checksums, std } = stageRuntime(host, dir);
    function verifyRuntime(files) {
      if (checksums !== `${files['rn-host']}  rn-host\n${files.start}  unikit-launcher\n${files[std]}  ${std}\n`) {
        throw new Error('Runtime files changed: run bun run runtime:build');
      }
    }
    verifyRuntime(await inventory(dir));
    for (const name of ['rn-host', 'start']) checkElf(join(dir, name), arch);
    checkElf(join(dir, std), arch, { library: true });
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('LD_')));
    const built = await compile(p, join(dir, 'rn-host'), dir, env);
    const files = await inventory(dir);
    verifyRuntime(files);
    if (files['rn-host'] !== built.hostHash || files['app.aot'] !== built.aot ||
        Object.keys(files).length !== 5 + built.assets) throw new Error('Package inputs changed during build');
    const manifest = JSON.stringify({ format: 1, id, app: p.app, files }, null, 2);
    if (Buffer.byteLength(manifest) > 8 * 1024 * 1024) throw new Error('Package manifest too large');
    writeFileSync(join(dir, 'manifest.json'), manifest, { flag: 'wx' });
    execFileSync('/usr/bin/mv', ['--no-copy', '--update=none-fail', '-T', '--', dir, output],
      { stdio: 'ignore', env: { LC_ALL: 'C' } });
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  console.log(`Packaged ${p.app}: ${join(output, 'start')}`);
}
