import {execFileSync} from 'node:child_process';
import {existsSync, lstatSync} from 'node:fs';
import {withSetupLock} from './clay-lock.mjs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {CLAY_DIR, claySDK} from './clay-sdk.mjs';
import {androidClaySDK} from './clay-android.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = join(root, 'runtime/rust/Cargo.toml');
const archive = join(root, '.build/clay-mobile-sdk/android-arm64');
const run = (file, args) => execFileSync(file, args, {cwd: root, stdio: ['ignore', 2, 2]});

function prepareSDK(android, desktopFabric = false) {
  const dir = android ? archive : join(CLAY_DIR, 'clay-sdk');
  const verify = () => {
    if (android) return androidClaySDK(dir);
    const sdk = claySDK(CLAY_DIR);
    if (sdk.platform === 'linux-x64' && (desktopFabric || sdk.source) && !sdk.cachePatch) throw new Error('Clay SDK needs the desktop cache patch');
    return sdk;
  };
  const needsBuild = () => {
    const existing = lstatSync(dir, {throwIfNoEntry: false});
    if (!existing) return true;
    if (!existing.isDirectory() || !lstatSync(join(dir, 'clay-sdk.json'), {throwIfNoEntry: false})?.isFile()) {
      throw new Error(`Refusing to replace unmanaged Clay SDK: ${dir}`);
    }
    try { verify(); return false; }
    catch (error) {
      if (error.code && error.code !== 'ENOENT') throw error;
      return true;
    }
  };
  if (!needsBuild()) return;
  return withSetupLock(join(root, '.build/clay-setup.sqlite'), () => {
    if (needsBuild()) {
      console.error(`UniKit: preparing the ${android ? 'Android ARM64' : 'desktop'} Clay SDK from pinned sources`);
      if (!android) run('cargo', ['build', '--locked', '--quiet', '--manifest-path', manifest,
        '--target-dir', join(root, 'runtime/rust/target'), '-p', 'unikit-clay']);
      const args = [join(root, 'src/clay-source.mjs')];
      if (android) args.push('--android');
      else args.push('--rebuild');
      if (!android && process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
        run('xvfb-run', ['-a', process.execPath, ...args]);
      } else run(process.execPath, args);
    }
    return verify();
  });
}

export async function prepareRuntime(target, clay, desktopFabric = false, project) {
  if (!existsSync(manifest)) return;
  if (target === 'ios') {
    if (clay) (await import('./clay-ios.mjs')).ensureIOSClaySDK();
    return;
  }
  if (target === 'android') {
    if (clay) prepareSDK(true);
    return;
  }
  if (desktopFabric) {
    const skia = project?.engine === 'skia';
    const args = [skia ? 'runtime/portable/build-skia-linux.sh' : 'runtime/portable/build-clay-linux.sh'];
    if (project?.pluginKey) {
      (await import('./rustra-plugins.mjs')).generateRustraCrate(project);
      args.push(project.pluginKey);
    }
    run('bash', args);
    if (skia) return;
    return prepareSDK(false, true);
  }
  run('cargo', ['build', '--locked', '--quiet', '--manifest-path', manifest,
    '--target-dir', join(root, 'runtime/rust/target'), '-p', clay ? 'unikit-clay' : 'unikit-engine', '-p', 'unikit-network']);
  if (clay) prepareSDK(false);
}
