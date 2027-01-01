import {execFile, execFileSync} from 'node:child_process';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);

export function readSwiftManifest(runner, dylib) {
  const stdout = execFileSync(runner, ['--manifest', dylib], {encoding: 'utf8', timeout: 15000});
  const manifest = JSON.parse(stdout.trim());
  if (!manifest || typeof manifest.name !== 'string' || !Array.isArray(manifest.methods)) {
    throw new Error(`Malformed Swift module manifest: ${dylib}`);
  }
  return manifest;
}

function parseEnvelope(stdout) {
  const envelope = JSON.parse(stdout.trim());
  if (!envelope || typeof envelope.ok !== 'boolean') {
    throw new Error('Malformed Swift module response');
  }
  if (!envelope.ok) {
    throw new Error(typeof envelope.error === 'string' ? envelope.error : 'Swift module error');
  }
  return envelope.value;
}

export function installSwiftNodeModules(runner, dylibs, nativeModuleProxy) {
  if (!runner || !Array.isArray(dylibs) || !dylibs.length) return;
  for (const dylib of dylibs) {
    const manifest = readSwiftManifest(runner, dylib);
    if (Object.hasOwn(nativeModuleProxy, manifest.name)) {
      throw new Error(`Duplicate native module: ${manifest.name}`);
    }
    const asyncSet = new Set(Array.isArray(manifest.asyncMethods) ? manifest.asyncMethods : []);
    const proxy = {};
    for (const methodName of manifest.methods) {
      if (asyncSet.has(methodName)) {
        proxy[methodName] = async (args = {}) => {
          const argsJson = JSON.stringify(args ?? {});
          const {stdout} = await execFileAsync(runner, ['--invoke', dylib, methodName, argsJson], {
            encoding: 'utf8',
            timeout: 45000,
            maxBuffer: 16 * 1024 * 1024,
          });
          return parseEnvelope(stdout);
        };
      } else {
        proxy[methodName] = (args = {}) => {
          const argsJson = JSON.stringify(args ?? {});
          const stdout = execFileSync(runner, ['--invoke', dylib, methodName, argsJson], {
            encoding: 'utf8',
            timeout: 15000,
            maxBuffer: 16 * 1024 * 1024,
          });
          return parseEnvelope(stdout);
        };
      }
    }
    nativeModuleProxy[manifest.name] = proxy;
  }
}
