import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {androidClaySDK, configureNDK} from '../../src/clay-android.mjs';

const serial = process.env.ANDROID_SERIAL;
assert.match(serial ?? '', /^emulator-\d+$/, 'Specify a dedicated emulator with ANDROID_SERIAL');
const {dir} = androidClaySDK(process.argv[2]);
const env = {...process.env, CARGO_TARGET_DIR: join(process.cwd(), '.build/android-host/cargo')};
configureNDK(env);
const ndk = env.ANDROID_NDK_HOME || join(env.ANDROID_HOME, 'ndk/29.0.14206865');
const tools = join(ndk, 'toolchains/llvm/prebuilt', `${process.platform}-x86_64`);
const target = 'aarch64-linux-android';
env.CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER = env.CC_aarch64_linux_android = join(tools, 'bin/aarch64-linux-android24-clang');
env.AR_aarch64_linux_android = join(tools, 'bin/llvm-ar');
const adb = (...args) => execFileSync('adb', ['-s', serial, ...args], {encoding: 'utf8', timeout: 65000, maxBuffer: 8 * 1024 * 1024});
assert.equal(adb('shell', 'getprop', 'ro.product.cpu.abi').trim(), 'arm64-v8a');
const remote = adb('shell', 'mktemp', '-d', '/data/local/tmp/unikit-clay.XXXXXXXX').trim();
assert.match(remote, /^\/data\/local\/tmp\/unikit-clay\.[A-Za-z0-9]{8}$/);
try {
  adb('push', join(dir, 'liblynx_clay_windowless.so'), join(dir, 'icudtl.dat'), join(tools, 'sysroot/usr/lib', target, 'libc++_shared.so'), remote + '/');
  for (const mode of ['renderer', 'standalone']) {
    const features = mode === 'standalone' ? ['--features', 'standalone'] : [];
    execFileSync('cargo', ['build', '--locked', '--manifest-path', 'runtime/rust/Cargo.toml', '--target', target,
      '-p', 'unikit-clay-mobile', '--no-default-features', ...features, '--release', '--example', 'lifecycle'], {env, stdio: 'inherit'});
    adb('push', join(env.CARGO_TARGET_DIR, target, 'release/examples/lifecycle'), remote + '/');
    const trace = adb('shell', `cd ${remote} && chmod 700 lifecycle && LD_LIBRARY_PATH=${remote} UNIKIT_CLAY_TRACE=1 ./lifecycle ${remote} 2>&1`);
    assert.match(trace, /CLAY_LIFECYCLE_OK/);
    assert.doesNotMatch(trace, /destroyed thread host|Maybe leaked|unknown task/i);
    console.log(`Android Clay ${mode}: empty, pending and updated surfaces recreated three times without shutdown warnings`);
  }
} finally {
  adb('shell', 'rm', '-rf', remote);
}
