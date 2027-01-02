import { existsSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveRoute } from './engine-defaults.mjs';
import { nativePackages } from './native-packages.mjs';
import {
  isCompatibleVersion,
  json,
  metroRequire,
  readProjectConfig,
  resolveAppName,
  resolveEntry,
  resolveHost,
  versionPins,
} from './project.mjs';
import { rustHost } from './rust.mjs';
import { rustraPlugins } from './rustra-plugins.mjs';
import { discoverSwiftModules } from './swift-modules.mjs';
import { mergeViewportOptions, resolveViewport } from './viewport.mjs';

const checkUsage = `unikit check [project] [--json] [--platform macos|linux|windows] [--engine skia|clay|rust|legacy]
  [--entry FILE] [--app NAME] [--standalone] [--rustra-plugin PACKAGE[,PACKAGE...]]
  [--viewport SPEC] [--fixed|--resizable] [--profile PROFILE] [--safe-area SPEC]`;

function checkCoreVersions(root, pkg, manifest, options) {
  const require = createRequire(manifest);
  let metro = null;
  try {
    metro = metroRequire(require);
  } catch {}
  const results = [];
  for (const [name, expected] of Object.entries(versionPins(options))) {
    const resolver = name === 'metro' ? metro : require;
    let installed = null;
    if (resolver) {
      try {
        installed = json(resolver.resolve(`${name}/package.json`)).version;
      } catch {}
    }
    const status = installed === null
      ? 'missing'
      : isCompatibleVersion(name, installed, expected, options)
        ? 'ok'
        : 'mismatch';
    results.push({ name, expected, installed, status });
  }
  let setupEnv = false;
  try {
    require.resolve('react-native/setup-env');
    setupEnv = true;
  } catch {}
  const deps = { ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.devDependencies };
  const appJsonPath = join(root, 'app.json');
  let hasExpoConfig = false;
  if (statSync(appJsonPath, { throwIfNoEntry: false })?.isFile()) {
    try {
      hasExpoConfig = Boolean(json(appJsonPath)?.expo);
    } catch {}
  }
  const expoPackages = Object.keys(deps).filter(name => name === 'expo' || name.startsWith('expo-')).sort();
  return { versions: results, setupEnv, expo: hasExpoConfig || expoPackages.length > 0, expoPackages };
}

async function checkHostStatus(route, target, hostPlatform, desktopFabric, pluginDir, macTargetEngine) {
  if (target !== hostPlatform) {
    return { ready: false, reason: `--platform ${target} requires a ${target} host`, autoPrepare: false };
  }
  try {
    if (route === 'skia') {
      const path = pluginDir ? join(pluginDir, 'unikit-skia') : rustHost('unikit-skia');
      return { ready: existsSync(path), path, autoPrepare: true };
    }
    if (route === 'clay' && desktopFabric) {
      const hostPath = pluginDir ? join(pluginDir, 'unikit-fabric') : rustHost('unikit-fabric');
      const hermesPath = pluginDir ? join(pluginDir, 'unikit-hermes') : rustHost('unikit-hermes');
      return { ready: existsSync(hostPath) && existsSync(hermesPath), path: hostPath, autoPrepare: true };
    }
    if (route === 'clay' || route === 'rust') {
      const path = rustHost(route === 'clay' ? 'unikit-clay' : 'unikit-engine');
      return { ready: true, path, autoPrepare: true };
    }
    if (target === 'macos') {
      const { macHost, macEngine } = await import('./macos.mjs');
      const path = macHost(macTargetEngine ?? macEngine);
      return { ready: true, path, autoPrepare: false };
    }
    const path = resolveHost();
    return { ready: true, path, autoPrepare: false };
  } catch (error) {
    return { ready: false, reason: error.message, autoPrepare: route !== 'legacy' };
  }
}

const desktopEngines = new Set(['skia', 'clay', 'rust', 'legacy']);
const macLegacyEngines = new Set(['bun', 'jsc', 'hermes', 'hermes-rustra']);

export function shellQuote(value) {
  return /^[A-Za-z0-9_./:-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

export async function inspectCompatibility(directory, values = {}, context = {}) {
  const hostPlatform = context.host ?? (process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform);
  const arch = context.arch ?? process.arch;
  const requested = values.platform?.[0] ?? hostPlatform;
  const route = resolveRoute({ engine: values.engine, command: 'doctor', values, requested, host: hostPlatform, arch });
  if (!['macos', 'linux', 'windows'].includes(requested)) {
    throw new Error('Unsupported platform: choose macos, linux or windows');
  }
  if (values.engine !== undefined && !desktopEngines.has(values.engine) && !(requested === 'macos' && macLegacyEngines.has(values.engine))) {
    throw new Error(`Unsupported --engine "${values.engine}": expected skia|clay|rust|legacy${requested === 'macos' ? '|bun|jsc|hermes|hermes-rustra' : ''}`);
  }
  if (route === 'skia' && (requested !== 'linux' || arch !== 'x64')) {
    throw new Error('--engine skia requires Linux x64');
  }
  if (values['rustra-plugin'] && (requested !== 'linux' || arch !== 'x64' || !(route === 'skia' || route === 'clay' && !values.standalone))) {
    throw new Error('--rustra-plugin requires Linux x64 Skia or Clay with Hermes');
  }
  if (values.standalone && (route !== 'clay' || requested !== 'linux')) {
    throw new Error('--standalone requires Linux Clay');
  }
  const desktopFabric = requested === 'linux' && arch === 'x64' && (route === 'skia' || route === 'clay' && !values.standalone);
  const root = realpathSync(directory);
  const manifest = join(root, 'package.json');
  if (!statSync(manifest, { throwIfNoEntry: false })?.isFile()) {
    throw new Error('No package.json here. Run unikit-engine in a React Native app or pass ./path/to/app.');
  }
  const pkg = json(manifest);
  const projectConfig = readProjectConfig(root, pkg);
  const viewport = resolveViewport(mergeViewportOptions(projectConfig.values, values));

  let app = null;
  let appError = null;
  try {
    app = resolveAppName(root, pkg, values, projectConfig.values);
  } catch (error) {
    appError = error.message;
  }

  let entry = null;
  let entryError = null;
  try {
    entry = resolveEntry(root, pkg.main, values.entry ?? projectConfig.values.entry, requested);
  } catch (error) {
    entryError = error.message;
  }

  const core = checkCoreVersions(root, pkg, manifest, { desktopFabric });
  let packages = [];
  let nativePackagesError = null;
  try {
    packages = nativePackages(root, requested, desktopFabric ? 'hermes-fabric' : route);
  } catch (error) {
    nativePackagesError = `Failed to scan native packages: ${error.message}`;
  }
  const pluginState = { root, nativePackages: packages };
  if (desktopFabric && !nativePackagesError) rustraPlugins(pluginState, values['rustra-plugin']);
  const swiftModules = requested === 'macos' ? discoverSwiftModules(root, 'macos', arch) : [];
  const swiftTargets = new Set(swiftModules.map(mod => mod.target).filter(Boolean));

  const plugins = pluginState.rustraPlugins ?? [];
  const pluginsByTarget = new Map();
  for (const plugin of plugins) {
    if (!plugin.target) continue;
    const list = pluginsByTarget.get(plugin.target) ?? [];
    list.push(plugin);
    pluginsByTarget.set(plugin.target, list);
  }

  const categories = {
    ready: [],
    pluginSelected: [],
    pluginAvailable: [],
    versionMismatch: [],
    unsupported: [],
  };

  for (const dep of packages) {
    if (dep.plugin) {
      categories.pluginSelected.push(dep);
      continue;
    }
    if (dep.adapter || swiftTargets.has(dep.name)) {
      categories.ready.push(dep);
      continue;
    }
    const candidates = pluginsByTarget.get(dep.name) ?? [];
    const matching = candidates.find(item => item.status === 'disabled' && item.metadataMatch);
    if (matching) {
      categories.pluginAvailable.push({
        ...dep,
        plugin: matching.name,
        pluginSource: matching.source ?? 'dependency',
        selectArgs: matching.selectArgs,
      });
      continue;
    }
    const mismatchedPlugin = candidates.find(item => item.status === 'disabled' && !item.metadataMatch);
    if (dep.support === 'version-mismatch' || mismatchedPlugin) {
      categories.versionMismatch.push({
        ...dep,
        ...(mismatchedPlugin && { plugin: mismatchedPlugin.name, reason: mismatchedPlugin.reason }),
      });
      continue;
    }
    categories.unsupported.push(dep);
  }

  const macTargetEngine = requested === 'macos' && route === 'legacy'
    ? (values.engine && values.engine !== 'legacy' ? values.engine : (await import('./macos.mjs')).macEngine)
    : null;
  const effectiveEngine = macTargetEngine ?? route;
  const host = await checkHostStatus(route, requested, hostPlatform, desktopFabric, pluginState.pluginDir, macTargetEngine);
  const blockers = [];
  if (appError) blockers.push(appError);
  if (entryError) blockers.push(entryError);
  if (nativePackagesError) blockers.push(nativePackagesError);
  if (route === 'legacy' && requested === 'linux' && viewport) {
    blockers.push('--viewport/--fixed/--resizable/--profile/--safe-area are not supported with Linux --engine legacy');
  }
  for (const item of core.versions) {
    if (item.status === 'missing') blockers.push(`Missing ${item.name} (expected ${item.expected})`);
    else if (item.status === 'mismatch') blockers.push(`${item.name}: expected ${item.expected}, found ${item.installed}`);
  }
  if (!core.setupEnv && core.versions.every(item => item.name !== 'react-native' || item.status !== 'missing')) {
    blockers.push('Missing react-native/setup-env');
  }

  if (!host.ready && !host.autoPrepare) {
    blockers.push(host.reason ?? 'Runtime host is unavailable');
  }

  const selectedNames = plugins.filter(item => item.status === 'selected').map(item => item.name);
  const availableNames = categories.pluginAvailable.map(item => item.plugin);
  const suggestedPlugins = [...new Set([...selectedNames, ...availableNames])];

  const pushFlag = (flag, value) => {
    const quoted = shellQuote(value);
    if (value.startsWith('-')) baseCmd.push(`${flag}=${quoted}`);
    else baseCmd.push(flag, quoted);
  };
  const baseCmd = ['unikit', 'dev'];
  if (directory !== '.' && directory !== '') baseCmd.push(shellQuote(directory));
  if (values.platform?.[0]) pushFlag('--platform', requested);
  if (values.engine) pushFlag('--engine', values.engine);
  if (values.standalone) baseCmd.push('--standalone');
  if (values.entry) pushFlag('--entry', values.entry);
  if (values.app) pushFlag('--app', values.app);
  if (values.viewport) pushFlag('--viewport', values.viewport);
  if (values.fixed) baseCmd.push('--fixed');
  if (values.resizable) baseCmd.push('--resizable');
  if (values.profile) pushFlag('--profile', values.profile);
  if (values['safe-area']) pushFlag('--safe-area', values['safe-area']);
  if (suggestedPlugins.length) baseCmd.push('--rustra-plugin', suggestedPlugins.join(','));
  const recommendedCommand = baseCmd.join(' ');
  const mobileCommand = viewport || (route === 'legacy' && requested === 'linux')
    ? recommendedCommand
    : `${recommendedCommand} --profile ios-phone --safe-area iphone`;

  const status = blockers.length
    ? 'blocked'
    : (categories.unsupported.length || categories.versionMismatch.length || categories.pluginAvailable.length)
      ? 'ready-with-gaps'
      : 'ready';

  return {
    status,
    root,
    app,
    entry,
    platform: requested,
    arch,
    engine: effectiveEngine,
    configSource: projectConfig.source,
    viewport,
    expo: core.expo,
    expoPackages: core.expoPackages,
    versions: core.versions,
    setupEnv: core.setupEnv,
    host,
    nativePackages: categories,
    rustraPlugins: plugins,
    swiftModules,
    blockers,
    recommendedCommand,
    mobileCommand,
  };
}

export function formatCompatibilityReport(report) {
  const lines = [];
  const label = report.status === 'ready'
    ? 'READY'
    : report.status === 'ready-with-gaps'
      ? 'READY WITH GAPS'
      : 'BLOCKED';
  lines.push(`UniKit Check: ${label}`);
  lines.push(`Project: ${report.app ?? '(unresolved)'} (${report.root})`);
  lines.push(`Target: ${report.platform}-${report.arch} · engine=${report.engine}${report.configSource ? ` · config=${report.configSource}` : ''}`);
  if (report.entry) lines.push(`Entry: ${report.entry}`);
  if (report.viewport) {
    lines.push(`Viewport: ${report.viewport.width}x${report.viewport.height} (${report.viewport.fixed ? 'fixed' : 'resizable'}${report.viewport.persona ? `, profile=${report.viewport.persona}` : ''})`);
  }

  lines.push('');
  lines.push('Core packages:');
  for (const item of report.versions) {
    const detail = item.status === 'ok'
      ? `${item.installed}`
      : item.status === 'missing'
        ? `missing (expected ${item.expected})`
        : `${item.installed} (expected ${item.expected})`;
    lines.push(`  [${item.status.toUpperCase()}] ${item.name}: ${detail}`);
  }
  if (report.expo) {
    lines.push(`  [INFO] Expo detected (${report.expoPackages.join(', ') || 'app.json#expo'}): bare RN entry and native modules are required; Expo runtime modules without adapters will not run.`);
  }

  const { ready, pluginSelected, pluginAvailable, versionMismatch, unsupported } = report.nativePackages;
  const totalNative = ready.length + pluginSelected.length + pluginAvailable.length + versionMismatch.length + unsupported.length;
  lines.push('');
  lines.push(`Native packages (${totalNative}):`);
  if (!totalNative) {
    lines.push('  None detected (pure JS / core React Native)');
  } else {
    for (const dep of ready) lines.push(`  [READY] ${dep.name}@${dep.version} -> ${dep.adapter ?? 'Swift module'}`);
    for (const dep of pluginSelected) lines.push(`  [PLUGIN ACTIVE] ${dep.name}@${dep.version} -> ${dep.plugin} (${dep.adapter})`);
    for (const dep of pluginAvailable) lines.push(`  [PLUGIN AVAILABLE] ${dep.name}@${dep.version} -> ${dep.plugin} (${dep.pluginSource}; enable with --rustra-plugin ${dep.plugin})`);
    for (const dep of versionMismatch) {
      const detail = dep.reason ?? `requires ${dep.requiredVersion}`;
      lines.push(`  [VERSION MISMATCH] ${dep.name}@${dep.version} (${detail})`);
    }
    for (const dep of unsupported) lines.push(`  [UNSUPPORTED] ${dep.name}@${dep.version} (no desktop adapter)`);
  }

  lines.push('');
  if (report.host.ready) {
    lines.push(`Runtime host: ready (${report.host.path})`);
  } else if (report.host.autoPrepare) {
    lines.push(`Runtime host: not built yet (first dev/build prepares it automatically)`);
  } else {
    lines.push(`Runtime host: missing (${report.host.reason})`);
  }

  if (report.blockers.length) {
    lines.push('');
    lines.push('Blockers:');
    for (const blocker of report.blockers) lines.push(`  - ${blocker}`);
  }

  lines.push('');
  lines.push('Run without editing app source:');
  lines.push(`  ${report.recommendedCommand}`);
  if (report.mobileCommand !== report.recommendedCommand) {
    lines.push('Phone-sized iOS persona:');
    lines.push(`  ${report.mobileCommand}`);
  }
  return lines.join('\n');
}

export async function runCheckCommand(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      json: { type: 'boolean' },
      standalone: { type: 'boolean' },
      entry: { type: 'string' },
      app: { type: 'string' },
      platform: { type: 'string', multiple: true },
      engine: { type: 'string' },
      'rustra-plugin': { type: 'string', multiple: true },
      viewport: { type: 'string' },
      fixed: { type: 'boolean' },
      resizable: { type: 'boolean' },
      profile: { type: 'string' },
      'safe-area': { type: 'string' },
    },
  });
  if (values.help) {
    console.log(checkUsage);
    return;
  }
  if (positionals.length > 1 || (values.platform && values.platform.length !== 1)) {
    throw new Error(checkUsage);
  }
  const directory = positionals[0] ?? '.';
  const report = await inspectCompatibility(directory, values);
  if (values.json) console.log(JSON.stringify(report, null, 2));
  else console.log(formatCompatibilityReport(report));
  if (report.status === 'blocked') process.exitCode = 1;
}
