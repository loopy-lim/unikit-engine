const info = globalThis.__unikitNative.invokeTyped('runtimeInfo', {});
if (info.os !== 'macos' || !info.arch || !info.version) throw new Error('Unexpected engine core');
console.log('RUSTRA_ENGINE_OK', info.os, info.arch, info.version);
require('./index');
