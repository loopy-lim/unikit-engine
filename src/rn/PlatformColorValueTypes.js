import parsePlatformColorArgs from 'unikit:parsePlatformColorArgs';

const semanticColors = Object.freeze({
  label: ['#000000', '#ffffff'],
  secondaryLabel: ['rgba(60,60,67,0.6)', 'rgba(235,235,245,0.6)'],
  tertiaryLabel: ['rgba(60,60,67,0.3)', 'rgba(235,235,245,0.3)'],
  quaternaryLabel: ['rgba(60,60,67,0.18)', 'rgba(235,235,245,0.18)'],
  systemFill: ['rgba(120,120,128,0.2)', 'rgba(120,120,128,0.36)'],
  secondarySystemFill: ['rgba(120,120,128,0.16)', 'rgba(120,120,128,0.32)'],
  tertiarySystemFill: ['rgba(118,118,128,0.12)', 'rgba(118,118,128,0.24)'],
  quaternarySystemFill: ['rgba(116,116,128,0.08)', 'rgba(118,118,128,0.18)'],
  placeholderText: ['rgba(60,60,67,0.3)', 'rgba(235,235,245,0.3)'],
  systemBackground: ['#ffffff', '#000000'],
  secondarySystemBackground: ['#f2f2f7', '#1c1c1e'],
  tertiarySystemBackground: ['#ffffff', '#2c2c2e'],
  systemGroupedBackground: ['#f2f2f7', '#000000'],
  secondarySystemGroupedBackground: ['#ffffff', '#1c1c1e'],
  tertiarySystemGroupedBackground: ['#f2f2f7', '#2c2c2e'],
  separator: ['rgba(60,60,67,0.29)', 'rgba(84,84,88,0.6)'],
  opaqueSeparator: ['#c6c6c8', '#38383a'],
  link: ['#007aff', '#0984ff'],
  darkText: ['#000000', '#000000'],
  lightText: ['rgba(255,255,255,0.6)', 'rgba(255,255,255,0.6)'],
  systemRed: ['#ff3b30', '#ff453a'],
  systemOrange: ['#ff9500', '#ff9f0a'],
  systemYellow: ['#ffcc00', '#ffd60a'],
  systemGreen: ['#34c759', '#30d158'],
  systemMint: ['#00c7be', '#63e6e2'],
  systemTeal: ['#30b0c7', '#40cbe0'],
  systemCyan: ['#32ade6', '#64d2ff'],
  systemBlue: ['#007aff', '#0a84ff'],
  systemIndigo: ['#5856d6', '#5e5ce6'],
  systemPurple: ['#af52de', '#bf5af2'],
  systemPink: ['#ff2d55', '#ff375f'],
  systemBrown: ['#a2845e', '#ac8e68'],
  systemGray: ['#8e8e93', '#8e8e93'],
  systemGray2: ['#aeaeb2', '#636366'],
  systemGray3: ['#c7c7cc', '#48484a'],
  systemGray4: ['#d1d1d6', '#3a3a3c'],
  systemGray5: ['#e5e5ea', '#2c2c2e'],
  systemGray6: ['#f2f2f7', '#1c1c1e'],
});

function isDarkMode() {
  return globalThis.nativeModuleProxy?.Appearance?.getColorScheme?.() === 'dark';
}

function getNormalizeColor() {
  return require('unikit:normalizeColor').default;
}

function toARGB(color, depth = 0) {
  if (depth > 4) return null;
  if (typeof color === 'number') return ((color << 24) | (color >>> 8)) >>> 0;
  const normalized = getNormalizeColor()(color);
  if (typeof normalized === 'number') return ((normalized << 24) | (normalized >>> 8)) >>> 0;
  if (normalized && typeof normalized === 'object') return resolveColorObject(normalized, depth + 1);
  return null;
}

function resolveSemantic(names, fallback, depth) {
  const index = isDarkMode() ? 1 : 0;
  if (Array.isArray(names)) {
    for (const name of names) {
      if (Object.hasOwn(semanticColors, name)) return toARGB(semanticColors[name][index], depth + 1);
    }
  }
  return fallback != null ? toARGB(fallback, depth + 1) : null;
}

function resolveColorObject(color, depth = 0) {
  if (depth > 4 || !color || typeof color !== 'object') return null;
  if ('dynamic' in color && color.dynamic != null) {
    const picked = isDarkMode() ? color.dynamic.dark : color.dynamic.light;
    return picked != null ? toARGB(picked, depth + 1) : null;
  }
  if ('semantic' in color) {
    return resolveSemantic(color.semantic, color.fallback, depth);
  }
  return null;
}

export const PlatformColor = (...args) => {
  const {names, fallback} = parsePlatformColorArgs(args);
  return fallback == null ? {semantic: names} : {semantic: names, fallback};
};

export const DynamicColorIOSPrivate = tuple => ({
  dynamic: {
    light: tuple.light,
    dark: tuple.dark,
    highContrastLight: tuple.highContrastLight,
    highContrastDark: tuple.highContrastDark,
  },
});

export const normalizeColorObject = color => {
  if (!color || typeof color !== 'object') return null;
  if ('semantic' in color) return color;
  if ('dynamic' in color && color.dynamic !== undefined) {
    const normalizeColor = getNormalizeColor();
    const {dynamic} = color;
    return {
      dynamic: {
        light: normalizeColor(dynamic.light),
        dark: normalizeColor(dynamic.dark),
        highContrastLight: normalizeColor(dynamic.highContrastLight),
        highContrastDark: normalizeColor(dynamic.highContrastDark),
      },
    };
  }
  return null;
};

export const processColorObject = color => resolveColorObject(color);

export const extractDynamicColor = color => {
  if (!color || typeof color !== 'object') return null;
  if ('semantic' in color || ('dynamic' in color && color.dynamic != null)) {
    return normalizeColorObject(color);
  }
  return null;
};

export const resolveDynamicColor = color => resolveColorObject(color);
