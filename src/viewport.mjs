const MIN_EDGE = 200;
const MAX_EDGE = 4096;
const MAX_INSET = 256;

const presets = Object.freeze({
  phone: { width: 390, height: 844, fixed: true, idiom: 'phone' },
  iphone: { width: 390, height: 844, fixed: true, idiom: 'phone' },
  'phone-se': { width: 375, height: 667, fixed: true, idiom: 'phone' },
  'phone-max': { width: 430, height: 932, fixed: true, idiom: 'phone' },
  tablet: { width: 768, height: 1024, fixed: false, idiom: 'pad' },
  ipad: { width: 768, height: 1024, fixed: false, idiom: 'pad' },
  desktop: { width: 800, height: 600, fixed: false, idiom: 'desktop' },
});

const safeAreaPresets = Object.freeze({
  none: { top: 0, right: 0, bottom: 0, left: 0 },
  iphone: { top: 47, right: 0, bottom: 34, left: 0 },
  'iphone-se': { top: 20, right: 0, bottom: 0, left: 0 },
});

const profiles = Object.freeze({
  desktop: { persona: null },
  ios: { persona: 'ios' },
  'ios-phone': { persona: 'ios', viewport: 'phone' },
  'ios-pad': { persona: 'ios', viewport: 'tablet' },
});

function parseDimensionSpec(raw) {
  const key = raw.trim().toLowerCase();
  if (Object.hasOwn(presets, key)) return { ...presets[key] };
  const match = /^(\d{3,4})x(\d{3,4})$/.exec(key);
  if (!match) {
    throw new Error(`Invalid --viewport "${raw}": expected phone|iphone|phone-se|phone-max|tablet|ipad|desktop or WxH`);
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width < MIN_EDGE || width > MAX_EDGE || height < MIN_EDGE || height > MAX_EDGE) {
    throw new Error(`Invalid --viewport "${raw}": dimensions must be between ${MIN_EDGE} and ${MAX_EDGE}`);
  }
  return { width, height, fixed: false, idiom: width <= 500 ? 'phone' : 'desktop' };
}

export function parseSafeArea(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const key = String(raw).trim().toLowerCase();
  if (Object.hasOwn(safeAreaPresets, key)) return { ...safeAreaPresets[key] };
  const parts = key.split(',');
  if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part.trim()))) {
    throw new Error(`Invalid --safe-area "${raw}": expected none|iphone|iphone-se or top,right,bottom,left`);
  }
  const [top, right, bottom, left] = parts.map(part => Number(part.trim()));
  if ([top, right, bottom, left].some(v => v < 0 || v > MAX_INSET)) {
    throw new Error(`Invalid --safe-area "${raw}": insets must be between 0 and ${MAX_INSET}`);
  }
  return { top, right, bottom, left };
}

export function mergeViewportOptions(defaults = {}, cli = {}) {
  if (cli.fixed && cli.resizable) {
    throw new Error('Cannot combine --fixed and --resizable');
  }
  const hasCliLock = cli.fixed !== undefined || cli.resizable !== undefined;
  return {
    viewport: cli.viewport ?? defaults.viewport,
    profile: cli.profile ?? defaults.profile,
    'safe-area': cli['safe-area'] ?? defaults.safeArea,
    fixed: hasCliLock ? cli.fixed : defaults.fixed,
    resizable: hasCliLock ? cli.resizable : defaults.resizable,
  };
}

export function resolveViewport(values = {}) {
  const hasFixed = values.fixed !== undefined;
  const hasResizable = values.resizable !== undefined;
  if (values.fixed && values.resizable) {
    throw new Error('Cannot combine --fixed and --resizable');
  }
  if (hasFixed && hasResizable && values.fixed === values.resizable) {
    throw new Error('Cannot combine --fixed and --resizable');
  }
  const profileName = values.profile !== undefined ? String(values.profile).trim().toLowerCase() : undefined;
  if (profileName !== undefined && !Object.hasOwn(profiles, profileName)) {
    throw new Error(`Invalid --profile "${values.profile}": expected desktop|ios|ios-phone|ios-pad`);
  }
  const profile = profileName ? profiles[profileName] : null;
  const viewportSpec = values.viewport ?? profile?.viewport;
  const hasViewport = viewportSpec !== undefined;
  const hasSafeArea = values['safe-area'] !== undefined;
  if (!hasViewport && !profile && !hasFixed && !hasResizable && !hasSafeArea) {
    return null;
  }
  const base = hasViewport ? parseDimensionSpec(String(viewportSpec)) : { ...presets.desktop };
  const fixed = hasFixed ? Boolean(values.fixed) : hasResizable ? !values.resizable : base.fixed;
  const persona = profile?.persona ?? null;
  const idiom = persona === 'ios'
    ? (base.idiom === 'desktop' ? 'phone' : base.idiom)
    : (hasViewport ? base.idiom : null);
  const safeArea = parseSafeArea(values['safe-area']);
  return {
    width: base.width,
    height: base.height,
    fixed,
    persona,
    idiom,
    safeArea,
  };
}

export function viewportEnv(viewport) {
  if (!viewport) return {};
  const env = {
    UNIKIT_WINDOW_WIDTH: String(viewport.width),
    UNIKIT_WINDOW_HEIGHT: String(viewport.height),
    UNIKIT_WINDOW_FIXED: viewport.fixed ? '1' : '0',
  };
  if (viewport.persona) env.UNIKIT_IOS_PROFILE = viewport.persona;
  if (viewport.idiom) env.UNIKIT_INTERFACE_IDIOM = viewport.idiom;
  if (viewport.safeArea) {
    const { top, right, bottom, left } = viewport.safeArea;
    env.UNIKIT_SAFE_AREA_INSETS = `${top},${right},${bottom},${left}`;
  }
  return env;
}

export function viewportShellExports(viewport) {
  const entries = Object.entries(viewportEnv(viewport));
  if (!entries.length) return '';
  return entries.map(([key, value]) => `export ${key}="\${${key}:-${value}}"`).join('\n') + '\n';
}

export function viewportCmdExports(viewport) {
  const entries = Object.entries(viewportEnv(viewport));
  if (!entries.length) return '';
  return entries.map(([key, value]) => `if not defined ${key} set "${key}=${value}"`).join('\r\n') + '\r\n';
}

export function viewportFromEnv(env = process.env) {
  const persona = env.UNIKIT_IOS_PROFILE === 'ios' ? 'ios' : null;
  const idiom = ['phone', 'pad', 'desktop', 'mac'].includes(env.UNIKIT_INTERFACE_IDIOM)
    ? env.UNIKIT_INTERFACE_IDIOM : null;
  let safeArea = null;
  if (env.UNIKIT_SAFE_AREA_INSETS) {
    try { safeArea = parseSafeArea(env.UNIKIT_SAFE_AREA_INSETS); } catch {}
  }
  return { persona, idiom, safeArea };
}
