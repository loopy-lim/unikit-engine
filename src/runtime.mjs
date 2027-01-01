import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { linkEnvironment, linkTarget } from './linking.mjs';
import { digest, inside, json, metroRequire } from './project.mjs';
import { viewportEnv } from './viewport.mjs';

const assetTypes = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'ttf', 'otf']);
const fontTypes = new Set(['ttf', 'otf']);
const fontLimits = { bytes: 16 * 1024 * 1024, files: 128, total: 64 * 1024 * 1024 };

function checkFont(file, budget) {
  const stat = lstatSync(file);
  if (!stat.isFile()) throw new Error(`Unsupported font source: ${file}`);
  if (stat.size > fontLimits.bytes) throw new Error(`Font too large: ${file}`);
  budget.files += 1;
  budget.bytes += stat.size;
  if (budget.files > fontLimits.files) throw new Error(`Too many fonts: more than ${fontLimits.files}`);
  if (budget.bytes > fontLimits.total) throw new Error(`Fonts exceed ${fontLimits.total} bytes`);
}

export function stageAssets(dir, assets, fonts) {
  const plan = [];
  const targets = new Set();
  const budget = { files: 0, bytes: 0 };
  for (const asset of assets) {
    if (!assetTypes.has(asset.type)) throw new Error(`Unsupported asset: ${asset.name}.${asset.type}`);
    const location = asset.httpServerLocation.replace(/^\//, '');
    if (!/^assets(?:\/|$)/.test(location) || location.split('/').includes('..') || /[/\\]/.test(asset.name)) {
      throw new Error(`Unsupported Metro asset location: ${location}/${asset.name}`);
    }
    if (asset.files.length !== asset.scales.length) throw new Error('Missing Metro asset scale');
    asset.files.forEach((file, i) => {
      const scale = asset.scales[i];
      if (!Number.isFinite(scale) || scale <= 0) throw new Error('Invalid Metro asset scale');
      if (asset.scales.indexOf(scale) !== i) return;
      const target = resolve(dir, location, `${asset.name}${scale === 1 ? '' : `@${scale}x`}.${asset.type}`);
      inside(join(dir, 'assets'), target);
      if (targets.has(target)) throw new Error(`Duplicate asset: ${target}`);
      targets.add(target);
      if (fontTypes.has(asset.type)) {
        checkFont(file, budget);
        fonts?.push(target.slice(resolve(dir, 'assets').length + 1));
      }
      plan.push([file, target]);
    });
  }
  for (const [file, target] of plan) {
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(file, target, constants.COPYFILE_EXCL);
  }
  return plan.length;
}

export function appFonts(root) {
  const assets = join(root, 'assets');
  const dir = join(assets, 'fonts');
  if (!existsSync(dir)) return [];
  for (const path of [assets, dir]) {
    if (!lstatSync(path).isDirectory()) throw new Error(`Unsupported fonts directory: ${path}`);
  }
  const found = readdirSync(dir).sort().flatMap(name => {
    const match = /^([^/\\]+)\.(ttf|otf)$/i.exec(name);
    return match ? [[join(dir, name), match[1], match[2].toLowerCase()]] : [];
  });
  const budget = { files: 0, bytes: 0 };
  for (const [file] of found) checkFont(file, budget);
  return found.map(([file, name, type]) => ({ type, httpServerLocation: '/assets/fonts', name, scales: [1], files: [file], hash: digest(readFileSync(file)) }));
}

export function mergeFonts(assets, fonts) {
  if (!fonts.length) return assets;
  const staged = new Set(assets.flatMap(asset => asset.files.map(file => realpathSync(file))));
  return [...assets, ...fonts.filter(font => !staged.has(realpathSync(font.files[0])))];
}

export function assetResponse(res, fonts) {
  const end = res.end;
  res.end = (body, ...args) => end.call(res, typeof body === 'string' && body[0] === '[' ? JSON.stringify(mergeFonts(JSON.parse(body), fonts)) : body, ...args);
}

const fontKeys = new Set(['FB_FONT', 'FB_FALLBACK_FONT', 'FB_BOLD_FONT', 'FB_EMOJI_FONT', 'FB_SYMBOL_FONT', 'FB_CJK_FONT']);

export function hostEnvironment(source, initialURL) {
  const env = Object.fromEntries(Object.entries(source).filter(([key]) => !key.startsWith('FB_') || fontKeys.has(key)));
  if (initialURL !== undefined) env.FB_INITIAL_URL = initialURL;
  return env;
}

export function appEnvironment(p, scheme) {
  return {
    FB_APP: p.app, FB_STORAGE_PATH: join(p.data, 'storage.sqlite'), FB_NATIVE_ANIMATED: '1',
    ...linkEnvironment(p, scheme), ...viewportEnv(p.viewport),
    ...(p.notifications === true ? { FB_ALLOW_NOTIFICATIONS: '1' } : {}),
  };
}

function checkExit(status, signal) {
  if (signal) throw new Error(`Host terminated by ${signal}`);
  if (status !== 0) throw Object.assign(new Error(`Host exited ${status}`), { exitCode: status });
}

export async function launchWindows(p, host, scheme, open) {
  const count = p.windows ?? 1;
  const controller = new AbortController();
  const children = new Set();
  const env = { ...hostEnvironment(process.env, p.initialURL), ...appEnvironment(p, scheme) };
  let deadline;
  function stop() {
    if (controller.signal.aborted) return;
    controller.abort();
    for (const child of children) child.kill();
    deadline = setTimeout(() => {
      for (const child of children) child.kill('SIGKILL');
    }, 3000);
  }
  async function start(args, extra) {
    controller.signal.throwIfAborted();
    const stdio = count > 1 ? ['ignore', 'inherit', 'inherit'] : 'inherit';
    const child = spawn(host, args, { cwd: p.root, env: { ...env, ...extra }, stdio });
    children.add(child);
    try {
      checkExit(...await once(child, 'close'));
    } finally {
      children.delete(child);
    }
  }
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    const results = await Promise.allSettled(Array.from({ length: count }, async (_, index) => {
      try {
        await open(start, controller.signal);
      } catch (error) {
        if (count > 1 && !controller.signal.aborted) console.error(`Window ${index + 1} failed`);
        throw error;
      }
    }));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  } finally {
    clearTimeout(deadline);
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

export function transformVersion(root, cacheVersion) {
  const files = [
    'package.json', 'babel.config.js', 'babel.config.cjs', 'babel.config.mjs', 'babel.config.json',
    'babel.config.cts', 'babel.config.ts', 'babel.config.mts',
    '.babelrc', '.babelrc.js', '.babelrc.cjs', '.babelrc.mjs', '.babelrc.json', '.babelrc.cts',
  ];
  const configs = files.map(name => {
    const file = join(root, name);
    return existsSync(file) ? digest(readFileSync(file)) : null;
  });
  return digest(JSON.stringify([root, cacheVersion, configs]));
}

export async function metroConfig(p) {
  const require = createRequire(join(p.root, 'package.json'));
  const metro = metroRequire(require)('metro');
  const framework = require('@react-native/metro-config');
  const setup = require.resolve('react-native/setup-env');
  framework.setFrameworkDefaults({ serializer: { getModulesRunBeforeMainModule: () => [setup] } });
  const defaults = framework.getDefaultConfig(p.root);
  const config = await metro.loadConfig({ cwd: p.root, maxWorkers: 6 }, defaults);
  if (realpathSync(config.projectRoot) !== p.root) throw new Error('Custom Metro projectRoot is not supported yet');
  config.cacheVersion = transformVersion(p.root, config.cacheVersion);
  return { metro, config };
}

export async function compile(p, host, dir, env = process.env) {
  const { metro, config } = await metroConfig(p);
  const bundle = join(dir, 'app.bundle.js');
  const result = await metro.runBuild(config, { entry: p.entry, platform: 'ios', dev: false, minify: false, assets: true, out: bundle });
  const assets = stageAssets(dir, mergeFonts(result.assets, appFonts(p.root)));
  const hostHash = digest(readFileSync(host));
  const child = spawnSync(host, ['compile', '--no-compile-runtime', `--outfile=${dir}/app.aot`, bundle],
    { cwd: p.root, env: hostEnvironment(env), stdio: 'inherit' });
  if (child.error) throw child.error;
  checkExit(child.status, child.signal);
  return { hostHash, entry: p.entry, app: p.app, assets, versions: p.versions, aot: digest(readFileSync(join(dir, 'app.aot'))) };
}

export async function build(p, host) {
  mkdirSync(p.cache, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(p.cache, 'build-'));
  try {
    const manifest = await compile(p, host, dir);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    writeFileSync(join(dir, 'pointer'), JSON.stringify(dir));
    renameSync(join(dir, 'pointer'), join(p.cache, 'latest.json'));
    console.log(`Built ${p.app}: ${dir} (${manifest.assets} assets)`);
    return dir;
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

export function link(p, host, rawURL) {
  const child = spawnSync(host, ['link'], {
    cwd: p.root, env: { ...hostEnvironment(process.env), FB_LINK_TARGET: linkTarget(p) },
    input: rawURL, timeout: 4000, killSignal: 'SIGKILL', stdio: ['pipe', 'ignore', 'ignore'],
  });
  if (child.status !== 0) throw new Error('URL not queued');
  console.log('URL queued');
}

export function run(p, host, dir = json(join(p.cache, 'latest.json')), scheme) {
  inside(realpathSync(p.cache), realpathSync(dir));
  const meta = json(join(dir, 'manifest.json'));
  const aot = join(dir, 'app.aot');
  if (meta.app !== p.app || meta.entry !== p.entry || digest(readFileSync(host)) !== meta.hostHash || digest(readFileSync(aot)) !== meta.aot) {
    throw new Error('Project, host or AOT mismatch: rebuild with unikit-engine build');
  }
  mkdirSync(p.data, { recursive: true, mode: 0o700 });
  return launchWindows(p, host, scheme, start => start([`--aot-program-file=${aot}`], {
    FB_BUNDLE_PATH: join(dir, 'app.bundle.js'),
  }));
}
