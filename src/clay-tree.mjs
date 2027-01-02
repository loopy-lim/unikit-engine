const MAX_DEPTH = 64;
const MAX_LENGTH = 1_000_000;
const MAX_PERCENT = 10_000;

const RAW_TEXT_NAMES = new Set(['RCTRawText', 'RawText']);
const TEXT_NAMES = new Set(['RCTText', 'RCTVirtualText', 'Paragraph', 'Text']);
const SCROLL_NAMES = new Set(['RCTScrollView', 'AndroidHorizontalScrollView', 'ScrollView']);
const IMAGE_NAMES = new Set(['RCTImageView', 'Image']);
const INPUT_SINGLE_NAMES = new Set(['RCTSinglelineTextInputView']);
const INPUT_MULTI_NAMES = new Set(['RCTMultilineTextInputView']);
const INPUT_GENERIC_NAMES = new Set(['AndroidTextInput', 'TextInput']);

const FLEX_DIRECTIONS = new Set(['column', 'row', 'column-reverse', 'row-reverse']);
const FLEX_WRAPS = new Set(['nowrap', 'wrap', 'wrap-reverse']);
const JUSTIFY_CONTENT = new Set([
  'flex-start', 'flex-end', 'center', 'space-between', 'space-around', 'space-evenly',
]);
const ALIGN_ITEMS = new Set(['flex-start', 'flex-end', 'center', 'stretch', 'baseline']);
const ALIGN_SELF = new Set(['auto', 'flex-start', 'flex-end', 'center', 'stretch', 'baseline']);
const ALIGN_CONTENT = new Set([
  'flex-start', 'flex-end', 'center', 'stretch', 'space-between', 'space-around',
]);
const POSITIONS = new Map([
  ['relative', 'relative'],
  ['absolute', 'absolute'],
  ['fixed', 'fixed'],
  ['sticky', 'sticky'],
  ['static', 'relative'],
]);
const OVERFLOWS = new Set(['visible', 'hidden', 'scroll']);
const DIRECTIONS = new Set(['ltr', 'rtl']);
const VISIBILITIES = new Set(['visible', 'hidden']);
const POINTER_EVENTS = new Set(['auto', 'none']);
const BORDER_STYLES = new Set(['solid', 'dashed', 'dotted']);
const FONT_STYLES = new Set(['normal', 'italic', 'oblique']);
const TEXT_ALIGNS = new Set(['left', 'center', 'right', 'start', 'end', 'justify']);
const VERTICAL_ALIGNS = new Map([
  ['top', 'top'],
  ['center', 'middle'],
  ['bottom', 'bottom'],
]);
const TEXT_DECORATION_LINES = new Map([
  ['none', 'none'],
  ['underline', 'underline'],
  ['line-through', 'line-through'],
  ['underline line-through', 'underline line-through'],
  ['line-through underline', 'underline line-through'],
]);
const TEXT_DECORATION_STYLES = new Set(['solid', 'double', 'dotted', 'dashed']);
const IMAGE_MODES = new Map([
  ['cover', 'aspectFill'],
  ['contain', 'aspectFit'],
  ['stretch', 'scaleToFill'],
  ['center', 'center'],
  ['repeat', 'scaleToFill'],
]);
const KEYBOARD_TYPES = new Map([
  ['numeric', 'number'],
  ['decimal-pad', 'number'],
  ['number-pad', 'digit'],
  ['phone-pad', 'tel'],
  ['email-address', 'email'],
]);
const CONFIRM_TYPES = new Set(['done', 'go', 'next', 'search', 'send']);
const FONT_WEIGHT_NAMES = new Map([
  ['normal', 'normal'],
  ['regular', 'normal'],
  ['bold', 'bold'],
  ['condensedbold', 'bold'],
  ['ultralight', '100'],
  ['thin', '200'],
  ['light', '300'],
  ['medium', '500'],
  ['semibold', '600'],
  ['heavy', '800'],
  ['black', '900'],
]);
const GENERIC_FONT_FAMILIES = new Set([
  'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui',
  'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong',
]);
const TRANSFORM_ORIGIN_KEYWORDS = new Set(['left', 'center', 'right', 'top', 'bottom']);
const NAMED_COLORS = new Set([
  'transparent', 'aliceblue', 'antiquewhite', 'aqua', 'aquamarine', 'azure', 'beige', 'bisque',
  'black', 'blanchedalmond', 'blue', 'blueviolet', 'brown', 'burlywood', 'cadetblue', 'chartreuse',
  'chocolate', 'coral', 'cornflowerblue', 'cornsilk', 'crimson', 'cyan', 'darkblue', 'darkcyan',
  'darkgoldenrod', 'darkgray', 'darkgreen', 'darkgrey', 'darkkhaki', 'darkmagenta',
  'darkolivegreen', 'darkorange', 'darkorchid', 'darkred', 'darksalmon', 'darkseagreen',
  'darkslateblue', 'darkslategray', 'darkslategrey', 'darkturquoise', 'darkviolet', 'deeppink',
  'deepskyblue', 'dimgray', 'dimgrey', 'dodgerblue', 'firebrick', 'floralwhite', 'forestgreen',
  'fuchsia', 'gainsboro', 'ghostwhite', 'gold', 'goldenrod', 'gray', 'green', 'greenyellow',
  'grey', 'honeydew', 'hotpink', 'indianred', 'indigo', 'ivory', 'khaki', 'lavender',
  'lavenderblush', 'lawngreen', 'lemonchiffon', 'lightblue', 'lightcoral', 'lightcyan',
  'lightgoldenrodyellow', 'lightgray', 'lightgreen', 'lightgrey', 'lightpink', 'lightsalmon',
  'lightseagreen', 'lightskyblue', 'lightslategray', 'lightslategrey', 'lightsteelblue',
  'lightyellow', 'lime', 'limegreen', 'linen', 'magenta', 'maroon', 'mediumaquamarine',
  'mediumblue', 'mediumorchid', 'mediumpurple', 'mediumseagreen', 'mediumslateblue',
  'mediumspringgreen', 'mediumturquoise', 'mediumvioletred', 'midnightblue', 'mintcream',
  'mistyrose', 'moccasin', 'navajowhite', 'navy', 'oldlace', 'olive', 'olivedrab', 'orange',
  'orangered', 'orchid', 'palegoldenrod', 'palegreen', 'paleturquoise', 'palevioletred',
  'papayawhip', 'peachpuff', 'peru', 'pink', 'plum', 'powderblue', 'purple', 'rebeccapurple',
  'red', 'rosybrown', 'royalblue', 'saddlebrown', 'salmon', 'sandybrown', 'seagreen', 'seashell',
  'sienna', 'silver', 'skyblue', 'slateblue', 'slategray', 'slategrey', 'snow', 'springgreen',
  'steelblue', 'tan', 'teal', 'thistle', 'tomato', 'turquoise', 'violet', 'wheat', 'white',
  'whitesmoke', 'yellow', 'yellowgreen',
]);

const UNSAFE_CSS_RE = /[;{}<>\\"\r\n\0]|\/\*|\*\/|url\s*\(|expression\s*\(|javascript:|data:|vbscript:|@import|behavior\s*:/i;
const PERCENT_RE = /^([+-]?(?:\d+\.?\d*|\.\d+))%$/;
const PX_RE = /^([+-]?(?:\d+\.?\d*|\.\d+))px$/i;
const ANGLE_RE = /^([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|turn|grad)$/i;
const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/;
const RGB_COLOR_RE = /^(rgba?)\(\s*([^)]+)\s*\)$/;
const HSL_COLOR_RE = /^(hsla?)\(\s*([^)]+)\s*\)$/;
const SAFE_FONT_NAME_RE = /^[\p{L}\p{M}\p{N} _.-]+$/u;

function formatNum(value) {
  const rounded = Math.round(value * 10000) / 10000;
  return Object.is(rounded, -0) || rounded === 0 ? '0' : String(rounded);
}

function finiteNumber(value, max = MAX_LENGTH) {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= max
    ? value
    : null;
}

function formatLength(value, {nonNegative = false, allowAuto = false, allowNone = false} = {}) {
  if (typeof value === 'number') {
    const n = finiteNumber(value);
    if (n === null) return null;
    return `${formatNum(nonNegative ? Math.max(0, n) : n)}px`;
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (allowAuto && trimmed === 'auto') return 'auto';
  if (allowNone && trimmed === 'none') return 'none';
  const pct = PERCENT_RE.exec(trimmed);
  if (pct) {
    const n = Number(pct[1]);
    if (!Number.isFinite(n) || Math.abs(n) > MAX_PERCENT) return null;
    return `${formatNum(nonNegative ? Math.max(0, n) : n)}%`;
  }
  const px = PX_RE.exec(trimmed);
  if (px) {
    const n = Number(px[1]);
    if (!Number.isFinite(n) || Math.abs(n) > MAX_LENGTH) return null;
    return `${formatNum(nonNegative ? Math.max(0, n) : n)}px`;
  }
  return null;
}

function clampByte(n) {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function clampUnit(n) {
  return Math.max(0, Math.min(1, n));
}

function parseRgbChannel(raw) {
  const s = raw.trim();
  const pct = PERCENT_RE.exec(s);
  if (pct) {
    const n = Number(pct[1]);
    return Number.isFinite(n) ? clampByte((n / 100) * 255) : null;
  }
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? clampByte(n) : null;
}

function parsePercentUnit(raw) {
  const pct = PERCENT_RE.exec(raw.trim());
  if (!pct) return null;
  const n = Number(pct[1]);
  return Number.isFinite(n) ? clampUnit(n / 100) : null;
}

function parseAlphaChannel(raw) {
  const s = raw.trim();
  const pct = PERCENT_RE.exec(s);
  if (pct) {
    const n = Number(pct[1]);
    return Number.isFinite(n) ? clampUnit(n / 100) : null;
  }
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? clampUnit(n) : null;
}

function hexByte(n) {
  return n.toString(16).padStart(2, '0');
}

function formatRgba(r, g, b, a) {
  const alpha = clampUnit(a);
  if (alpha >= 1) return `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`;
  return `rgba(${r},${g},${b},${formatNum(alpha)})`;
}

function parseColor(value, opacityMultiplier = 1) {
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < -2147483648 || value > 4294967295) return null;
    const u = value >>> 0;
    const a = ((u >>> 24) & 0xff) / 255;
    const r = (u >>> 16) & 0xff;
    const g = (u >>> 8) & 0xff;
    const b = u & 0xff;
    return formatRgba(r, g, b, a * opacityMultiplier);
  }
  if (typeof value !== 'string') return null;
  const s = value.trim().toLowerCase();
  if (!s || s.length > 64 || UNSAFE_CSS_RE.test(s)) return null;
  if (HEX_COLOR_RE.test(s)) {
    let r, g, b, a = 1;
    if (s.length === 4 || s.length === 5) {
      r = parseInt(s[1] + s[1], 16);
      g = parseInt(s[2] + s[2], 16);
      b = parseInt(s[3] + s[3], 16);
      if (s.length === 5) a = parseInt(s[4] + s[4], 16) / 255;
    } else {
      r = parseInt(s.slice(1, 3), 16);
      g = parseInt(s.slice(3, 5), 16);
      b = parseInt(s.slice(5, 7), 16);
      if (s.length === 9) a = parseInt(s.slice(7, 9), 16) / 255;
    }
    return formatRgba(r, g, b, a * opacityMultiplier);
  }
  const rgbMatch = RGB_COLOR_RE.exec(s);
  if (rgbMatch) {
    const fn = rgbMatch[1];
    const parts = rgbMatch[2].split(',');
    if ((fn === 'rgb' && parts.length !== 3) || (fn === 'rgba' && parts.length !== 4)) return null;
    const r = parseRgbChannel(parts[0]);
    const g = parseRgbChannel(parts[1]);
    const b = parseRgbChannel(parts[2]);
    const a = fn === 'rgba' ? parseAlphaChannel(parts[3]) : 1;
    if (r === null || g === null || b === null || a === null) return null;
    return formatRgba(r, g, b, a * opacityMultiplier);
  }
  const hslMatch = HSL_COLOR_RE.exec(s);
  if (hslMatch) {
    const fn = hslMatch[1];
    const parts = hslMatch[2].split(',');
    if ((fn === 'hsl' && parts.length !== 3) || (fn === 'hsla' && parts.length !== 4)) return null;
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(parts[0].trim())) return null;
    const h = Number(parts[0].trim());
    const sat = parsePercentUnit(parts[1]);
    const light = parsePercentUnit(parts[2]);
    const a = fn === 'hsla' ? parseAlphaChannel(parts[3]) : 1;
    if (!Number.isFinite(h) || Math.abs(h) > 36000 || sat === null || light === null || a === null) {
      return null;
    }
    const alpha = clampUnit(a * opacityMultiplier);
    if (alpha >= 1) return `hsl(${formatNum(h)},${formatNum(sat * 100)}%,${formatNum(light * 100)}%)`;
    return `hsla(${formatNum(h)},${formatNum(sat * 100)}%,${formatNum(light * 100)}%,${formatNum(alpha)})`;
  }
  if (NAMED_COLORS.has(s)) {
    if (opacityMultiplier < 1) {
      if (s === 'transparent') return 'rgba(0,0,0,0)';
      if (s === 'black') return formatRgba(0, 0, 0, opacityMultiplier);
      if (s === 'white') return formatRgba(255, 255, 255, opacityMultiplier);
    }
    return s;
  }
  return null;
}

function parseFontWeight(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 1 || value > 1000) return null;
    const clamped = Math.max(100, Math.min(900, Math.round(value / 100) * 100));
    return String(clamped);
  }
  if (typeof value !== 'string') return null;
  const s = value.trim().toLowerCase();
  if (FONT_WEIGHT_NAMES.has(s)) return FONT_WEIGHT_NAMES.get(s);
  if (/^[1-9]00$/.test(s)) return s;
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    if (n >= 1 && n <= 1000) return String(Math.max(100, Math.min(900, Math.round(n / 100) * 100)));
  }
  return null;
}

function sanitizeFontFamily(value) {
  if (typeof value !== 'string') return null;
  const families = [];
  for (const raw of value.split(',')) {
    if (families.length >= 8) break;
    let item = raw.trim();
    if (
      (item.startsWith('"') && item.endsWith('"') && item.length >= 2) ||
      (item.startsWith("'") && item.endsWith("'") && item.length >= 2)
    ) {
      item = item.slice(1, -1).trim();
    }
    if (!item || item.length > 128 || UNSAFE_CSS_RE.test(item) || !SAFE_FONT_NAME_RE.test(item)) {
      continue;
    }
    const normalized = item.replace(/\s+/g, ' ');
    const lower = normalized.toLowerCase();
    if (GENERIC_FONT_FAMILIES.has(lower)) {
      families.push(lower);
    } else if (/[\s.]|^\d/.test(normalized)) {
      families.push(`'${normalized}'`);
    } else {
      families.push(normalized);
    }
  }
  return families.length ? families.join(',') : null;
}

function parseAngle(value) {
  if (typeof value === 'number') {
    const n = finiteNumber(value, 360000);
    return n === null ? null : `${formatNum(n)}deg`;
  }
  if (typeof value !== 'string') return null;
  const m = ANGLE_RE.exec(value.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || Math.abs(n) > 360000) return null;
  return `${formatNum(n)}${m[2].toLowerCase()}`;
}

function parseTransform(transform) {
  if (!Array.isArray(transform) || transform.length === 0) return {transform: null, perspective: null};
  const ops = [];
  let perspective = null;
  for (const step of transform) {
    if (!step || typeof step !== 'object' || Array.isArray(step)) continue;
    for (const [key, val] of Object.entries(step)) {
      switch (key) {
        case 'perspective': {
          const n = finiteNumber(val);
          if (n !== null && n > 0) perspective = `${formatNum(n)}px`;
          break;
        }
        case 'translate': {
          if (Array.isArray(val) && (val.length === 1 || val.length === 2)) {
            const x = formatLength(val[0]);
            const y = val.length === 2 ? formatLength(val[1]) : null;
            if (x !== null && (val.length === 1 || y !== null)) {
              ops.push(y !== null ? `translate(${x},${y})` : `translate(${x})`);
            }
          }
          break;
        }
        case 'translateX':
        case 'translateY': {
          const len = formatLength(val);
          if (len !== null) ops.push(`${key}(${len})`);
          break;
        }
        case 'translateZ': {
          const n = finiteNumber(val);
          if (n !== null) ops.push(`translateZ(${formatNum(n)}px)`);
          break;
        }
        case 'scale':
        case 'scaleX':
        case 'scaleY': {
          const n = finiteNumber(val, 1000);
          if (n !== null) ops.push(`${key}(${formatNum(n)})`);
          break;
        }
        case 'rotate':
        case 'rotateX':
        case 'rotateY':
        case 'rotateZ':
        case 'skewX':
        case 'skewY': {
          const a = parseAngle(val);
          if (a !== null) ops.push(`${key}(${a})`);
          break;
        }
        case 'matrix': {
          if (Array.isArray(val) && (val.length === 6 || val.length === 16)) {
            const nums = val.map(v => finiteNumber(v));
            if (nums.every(v => v !== null)) {
              const fn = val.length === 16 ? 'matrix3d' : 'matrix';
              ops.push(`${fn}(${nums.map(formatNum).join(',')})`);
            }
          }
          break;
        }
        default:
          break;
      }
    }
  }
  return {transform: ops.length ? ops.join(' ') : null, perspective};
}

function parseTransformOriginToken(token) {
  if (typeof token === 'string') {
    const lower = token.trim().toLowerCase();
    if (TRANSFORM_ORIGIN_KEYWORDS.has(lower)) return lower;
  }
  return formatLength(token);
}

function parseTransformOrigin(value) {
  let parts;
  if (Array.isArray(value)) {
    parts = value.slice(0, 2);
  } else if (typeof value === 'string') {
    if (UNSAFE_CSS_RE.test(value)) return null;
    parts = value.trim().split(/\s+/).slice(0, 2);
  } else {
    return null;
  }
  if (!parts.length) return null;
  const formatted = parts.map(parseTransformOriginToken);
  if (formatted.some(v => v === null)) return null;
  return formatted.join(' ');
}

function parseAspectRatio(value) {
  const n = finiteNumber(value);
  if (n !== null) return n > 0 ? formatNum(n) : null;
  if (typeof value === 'string') {
    const m = /^(\d+(?:\.\d+)?)\s*(?:\/\s*(\d+(?:\.\d+)?))?$/.exec(value.trim());
    if (!m) return null;
    const a = Number(m[1]);
    const b = m[2] !== undefined ? Number(m[2]) : 1;
    if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return null;
    const ratio = a / b;
    return Number.isFinite(ratio) && ratio > 0 && ratio <= MAX_LENGTH ? formatNum(ratio) : null;
  }
  return null;
}

function parseBoxShadows(props) {
  if (Array.isArray(props.boxShadow)) {
    const out = [];
    for (const item of props.boxShadow) {
      if (!item || typeof item !== 'object') continue;
      const ox = formatLength(item.offsetX ?? 0);
      const oy = formatLength(item.offsetY ?? 0);
      if (ox === null || oy === null) continue;
      const blur = item.blurRadius !== undefined ? formatLength(item.blurRadius, {nonNegative: true}) : '0px';
      const spread = item.spreadDistance !== undefined ? formatLength(item.spreadDistance) : null;
      if (blur === null || (item.spreadDistance !== undefined && spread === null)) continue;
      const color = item.color !== undefined ? parseColor(item.color) : '#000000';
      if (color === null) continue;
      const tokens = [];
      if (item.inset === true) tokens.push('inset');
      tokens.push(ox, oy, blur);
      if (spread !== null) tokens.push(spread);
      tokens.push(color);
      out.push(tokens.join(' '));
    }
    if (out.length) return out.join(',');
  }
  const hasLegacyShadow = props.shadowOffset !== undefined || props.shadowRadius !== undefined ||
    (props.shadowOpacity !== undefined && finiteNumber(props.shadowOpacity, 10) > 0 && props.shadowColor !== undefined);
  if (!hasLegacyShadow) return null;
  const opacity = props.shadowOpacity !== undefined ? finiteNumber(props.shadowOpacity, 10) : 1;
  if (opacity === null || opacity <= 0) return null;
  const ox = finiteNumber(props.shadowOffset?.width) ?? 0;
  const oy = finiteNumber(props.shadowOffset?.height) ?? 0;
  const blur = Math.max(0, finiteNumber(props.shadowRadius) ?? 0);
  if (ox === 0 && oy === 0 && blur === 0) return null;
  const color = parseColor(props.shadowColor ?? '#000000', clampUnit(opacity));
  if (!color) return null;
  return `${formatNum(ox)}px ${formatNum(oy)}px ${formatNum(blur)}px ${color}`;
}

function parseTextShadow(props) {
  const hasOffset = props.textShadowOffset && typeof props.textShadowOffset === 'object';
  const hasRadius = props.textShadowRadius !== undefined;
  if (!hasOffset && !hasRadius) return null;
  const ox = finiteNumber(props.textShadowOffset?.width) ?? 0;
  const oy = finiteNumber(props.textShadowOffset?.height) ?? 0;
  const blur = Math.max(0, finiteNumber(props.textShadowRadius) ?? 0);
  if (ox === 0 && oy === 0 && blur === 0) return null;
  const color = parseColor(props.textShadowColor ?? 'rgba(0,0,0,0.5)');
  if (!color) return null;
  return `${formatNum(ox)}px ${formatNum(oy)}px ${formatNum(blur)}px ${color}`;
}

function resolveEdges(props, prefix, opts) {
  const base = formatLength(props[prefix], opts);
  const vert = formatLength(props[`${prefix}Vertical`], opts);
  const horiz = formatLength(props[`${prefix}Horizontal`], opts);
  const block = formatLength(props[`${prefix}Block`], opts);
  const inline = formatLength(props[`${prefix}Inline`], opts);
  const top = formatLength(props[`${prefix}Top`], opts)
    ?? formatLength(props[`${prefix}BlockStart`], opts)
    ?? block ?? vert ?? base;
  const bottom = formatLength(props[`${prefix}Bottom`], opts)
    ?? formatLength(props[`${prefix}BlockEnd`], opts)
    ?? block ?? vert ?? base;
  const left = formatLength(props[`${prefix}Left`], opts) ?? inline ?? horiz ?? base;
  const right = formatLength(props[`${prefix}Right`], opts) ?? inline ?? horiz ?? base;
  const inlineStart = formatLength(props[`${prefix}InlineStart`], opts)
    ?? formatLength(props[`${prefix}Start`], opts);
  const inlineEnd = formatLength(props[`${prefix}InlineEnd`], opts)
    ?? formatLength(props[`${prefix}End`], opts);
  return {top, right, bottom, left, inlineStart, inlineEnd};
}

function emitEdges(decl, cssPrefix, edges) {
  const {top, right, bottom, left, inlineStart, inlineEnd} = edges;
  if (top !== null && top === right && right === bottom && bottom === left) {
    decl(cssPrefix, top);
  } else {
    if (top !== null) decl(`${cssPrefix}-top`, top);
    if (right !== null) decl(`${cssPrefix}-right`, right);
    if (bottom !== null) decl(`${cssPrefix}-bottom`, bottom);
    if (left !== null) decl(`${cssPrefix}-left`, left);
  }
  if (inlineStart !== null) decl(`${cssPrefix}-inline-start`, inlineStart);
  if (inlineEnd !== null) decl(`${cssPrefix}-inline-end`, inlineEnd);
}

function emitInsets(decl, props) {
  const opts = {allowAuto: true};
  const base = formatLength(props.inset, opts);
  const block = formatLength(props.insetBlock, opts);
  const inline = formatLength(props.insetInline, opts);
  const top = formatLength(props.top, opts) ?? formatLength(props.insetBlockStart, opts) ?? block ?? base;
  const bottom = formatLength(props.bottom, opts) ?? formatLength(props.insetBlockEnd, opts) ?? block ?? base;
  const left = formatLength(props.left, opts) ?? inline ?? base;
  const right = formatLength(props.right, opts) ?? inline ?? base;
  const start = formatLength(props.insetInlineStart, opts) ?? formatLength(props.start, opts);
  const end = formatLength(props.insetInlineEnd, opts) ?? formatLength(props.end, opts);
  if (top !== null) decl('top', top);
  if (right !== null) decl('right', right);
  if (bottom !== null) decl('bottom', bottom);
  if (left !== null) decl('left', left);
  if (start !== null) decl('inset-inline-start', start);
  if (end !== null) decl('inset-inline-end', end);
}

function emitBorders(decl, props) {
  const wOpts = {nonNegative: true};
  const bw = formatLength(props.borderWidth, wOpts);
  const bwTop = formatLength(props.borderTopWidth, wOpts) ?? bw;
  const bwRight = formatLength(props.borderRightWidth, wOpts) ?? bw;
  const bwBottom = formatLength(props.borderBottomWidth, wOpts) ?? bw;
  const bwLeft = formatLength(props.borderLeftWidth, wOpts) ?? bw;
  const bwStart = formatLength(props.borderStartWidth, wOpts);
  const bwEnd = formatLength(props.borderEndWidth, wOpts);

  let hasPositiveWidth = false;
  for (const w of [bwTop, bwRight, bwBottom, bwLeft, bwStart, bwEnd]) {
    if (w !== null && w !== '0px' && w !== '0%') hasPositiveWidth = true;
  }

  if (bwTop !== null && bwTop === bwRight && bwRight === bwBottom && bwBottom === bwLeft) {
    decl('border-width', bwTop);
  } else {
    if (bwTop !== null) decl('border-top-width', bwTop);
    if (bwRight !== null) decl('border-right-width', bwRight);
    if (bwBottom !== null) decl('border-bottom-width', bwBottom);
    if (bwLeft !== null) decl('border-left-width', bwLeft);
  }
  if (bwStart !== null) decl('border-inline-start-width', bwStart);
  if (bwEnd !== null) decl('border-inline-end-width', bwEnd);

  if (typeof props.borderStyle === 'string' && BORDER_STYLES.has(props.borderStyle)) {
    decl('border-style', props.borderStyle);
  } else if (hasPositiveWidth) {
    decl('border-style', 'solid');
  }

  const bc = parseColor(props.borderColor);
  const bcBlock = parseColor(props.borderBlockColor);
  const bcTop = parseColor(props.borderTopColor) ?? parseColor(props.borderBlockStartColor) ?? bcBlock ?? bc;
  const bcBottom = parseColor(props.borderBottomColor) ?? parseColor(props.borderBlockEndColor) ?? bcBlock ?? bc;
  const bcRight = parseColor(props.borderRightColor) ?? bc;
  const bcLeft = parseColor(props.borderLeftColor) ?? bc;
  const bcStart = parseColor(props.borderStartColor);
  const bcEnd = parseColor(props.borderEndColor);

  if (bcTop !== null && bcTop === bcRight && bcRight === bcBottom && bcBottom === bcLeft) {
    decl('border-color', bcTop);
  } else {
    if (bcTop !== null) decl('border-top-color', bcTop);
    if (bcRight !== null) decl('border-right-color', bcRight);
    if (bcBottom !== null) decl('border-bottom-color', bcBottom);
    if (bcLeft !== null) decl('border-left-color', bcLeft);
  }
  if (bcStart !== null) decl('border-inline-start-color', bcStart);
  if (bcEnd !== null) decl('border-inline-end-color', bcEnd);

  const rOpts = {nonNegative: true};
  const br = formatLength(props.borderRadius, rOpts);
  const brTL = formatLength(props.borderTopLeftRadius, rOpts) ?? br;
  const brTR = formatLength(props.borderTopRightRadius, rOpts) ?? br;
  const brBR = formatLength(props.borderBottomRightRadius, rOpts) ?? br;
  const brBL = formatLength(props.borderBottomLeftRadius, rOpts) ?? br;
  const brSS = formatLength(props.borderStartStartRadius, rOpts) ?? formatLength(props.borderTopStartRadius, rOpts);
  const brSE = formatLength(props.borderStartEndRadius, rOpts) ?? formatLength(props.borderTopEndRadius, rOpts);
  const brES = formatLength(props.borderEndStartRadius, rOpts) ?? formatLength(props.borderBottomStartRadius, rOpts);
  const brEE = formatLength(props.borderEndEndRadius, rOpts) ?? formatLength(props.borderBottomEndRadius, rOpts);

  if (brTL !== null && brTL === brTR && brTR === brBR && brBR === brBL) {
    decl('border-radius', brTL);
  } else {
    if (brTL !== null) decl('border-top-left-radius', brTL);
    if (brTR !== null) decl('border-top-right-radius', brTR);
    if (brBR !== null) decl('border-bottom-right-radius', brBR);
    if (brBL !== null) decl('border-bottom-left-radius', brBL);
  }
  if (brSS !== null) decl('border-start-start-radius', brSS);
  if (brSE !== null) decl('border-start-end-radius', brSE);
  if (brES !== null) decl('border-end-start-radius', brES);
  if (brEE !== null) decl('border-end-end-radius', brEE);
}

function emitTypography(decl, props, kind, pushRaw) {
  const color = parseColor(props.color);
  if (color !== null) decl('color', color);

  const fontSize = finiteNumber(props.fontSize, 1024);
  if (fontSize !== null && fontSize > 0) decl('font-size', `${formatNum(fontSize)}px`);

  const lineHeight = finiteNumber(props.lineHeight, 4096);
  if (lineHeight !== null && lineHeight > 0) decl('line-height', `${formatNum(lineHeight)}px`);

  const letterSpacing = finiteNumber(props.letterSpacing, 1024);
  if (letterSpacing !== null) decl('letter-spacing', `${formatNum(letterSpacing)}px`);

  const fontWeight = parseFontWeight(props.fontWeight);
  if (fontWeight !== null) decl('font-weight', fontWeight);

  if (typeof props.fontStyle === 'string' && FONT_STYLES.has(props.fontStyle)) {
    decl('font-style', props.fontStyle);
  }

  const fontFamily = sanitizeFontFamily(props.fontFamily);
  if (fontFamily !== null) decl('font-family', fontFamily);

  if (typeof props.textAlign === 'string' && TEXT_ALIGNS.has(props.textAlign)) {
    decl('text-align', props.textAlign);
  }

  if (kind === 'text' && typeof props.textAlignVertical === 'string' && VERTICAL_ALIGNS.has(props.textAlignVertical)) {
    decl('vertical-align', VERTICAL_ALIGNS.get(props.textAlignVertical));
  }

  const decLine = typeof props.textDecorationLine === 'string' && TEXT_DECORATION_LINES.has(props.textDecorationLine)
    ? TEXT_DECORATION_LINES.get(props.textDecorationLine)
    : null;
  const decStyle = typeof props.textDecorationStyle === 'string' && TEXT_DECORATION_STYLES.has(props.textDecorationStyle)
    ? props.textDecorationStyle
    : null;
  const decColor = parseColor(props.textDecorationColor);

  if (decLine !== null) {
    if (decLine === 'none') {
      decl('text-decoration', 'none');
    } else {
      const parts = [decLine];
      if (decStyle !== null) parts.push(decStyle);
      if (decColor !== null) parts.push(decColor);
      decl('text-decoration', parts.join(' '));
    }
  } else if (decColor !== null) {
    decl('text-decoration-color', decColor);
  }

  const textShadow = parseTextShadow(props);
  if (textShadow !== null) decl('text-shadow', textShadow);

  if (props.textTransform === 'uppercase' || props.textTransform === 'lowercase' || props.textTransform === 'capitalize') {
    decl('text-transform', props.textTransform);
  }

  const variantFeatures = new Map([
    ['small-caps', 'smcp'], ['oldstyle-nums', 'onum'], ['lining-nums', 'lnum'],
    ['tabular-nums', 'tnum'], ['proportional-nums', 'pnum'],
  ]);
  const stylistic = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
    'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
  if (Array.isArray(props.fontVariant)) {
    const features = [];
    for (const value of props.fontVariant) {
      const index = typeof value === 'string' && value.startsWith('stylistic-') ? stylistic.indexOf(value.slice(10)) : -1;
      const feature = variantFeatures.get(value) ?? (index >= 0 ? `ss${String(index + 1).padStart(2, '0')}` : null);
      if (feature !== null) features.push(`"${feature}" 1`);
    }
    if (features.length > 0) pushRaw(`font-feature-settings:${features.join(', ')}`);
  }

  if (kind === 'text') {
    const lines = Number.isInteger(props.numberOfLines) && props.numberOfLines >= 1 ? props.numberOfLines : 0;
    if (props.ellipsizeMode === 'clip') {
      decl('text-overflow', 'clip');
    } else if (lines > 0 && (props.ellipsizeMode === undefined || props.ellipsizeMode === 'tail' || props.ellipsizeMode === 'head' || props.ellipsizeMode === 'middle')) {
      decl('text-overflow', 'ellipsis');
    }
  }

  if (kind === 'input' || kind === 'textarea') {
    const placeholderColor = parseColor(props.placeholderTextColor);
    if (placeholderColor !== null) decl('-x-placeholder-color', placeholderColor);
    if (props.caretHidden === true) {
      decl('caret-color', 'rgba(0,0,0,0)');
    } else {
      const caretColor = parseColor(props.cursorColor);
      if (caretColor !== null) decl('caret-color', caretColor);
    }
  }
}

const svgShapes = new Map([
  ['RNSVGGroup', 'g'], ['RNSVGPath', 'path'], ['RNSVGRect', 'rect'], ['RNSVGCircle', 'circle'],
  ['RNSVGEllipse', 'ellipse'], ['RNSVGLine', 'line'], ['RNSVGDefs', 'defs'],
  ['RNSVGLinearGradient', 'linearGradient'], ['RNSVGRadialGradient', 'radialGradient'],
  ['RNSVGPolygon', 'polygon'], ['RNSVGPolyline', 'polyline'],
]);
const svgId = value => typeof value === 'string' && /^[a-zA-Z_][a-zA-Z0-9_.:-]{0,127}$/.test(value);
const svgWarnings = new Set();
function unsupportedSvg(item) {
  if (svgWarnings.has(item) || svgWarnings.size >= 16) return;
  svgWarnings.add(item);
  globalThis.console?.warn(`Unsupported Clay SVG: ${item}`);
}

function svgContent(node, ctx, depth) {
  const props = node.props ?? {};
  const size = (requested, fallback) => {
    const n = Number(requested);
    return Number.isFinite(n) && n > 0 ? Math.min(4096, Math.ceil(n)) : Math.min(4096, Math.max(1, Number(fallback) || 24));
  };
  const width = size(props.width ?? props.bbWidth, props.vbWidth);
  const height = size(props.height ?? props.bbHeight, props.vbHeight);
  ctx.budget.pixels -= width * height;
  if (ctx.budget.pixels < 0 || width * height > 8388608) throw new Error('Clay SVG exceeds pixel budget');
  const viewBox = [props.minX ?? 0, props.minY ?? 0, props.vbWidth ?? width, props.vbHeight ?? height];
  if (!viewBox.every(Number.isFinite) || viewBox[2] <= 0 || viewBox[3] <= 0) throw new Error('Invalid SVG viewBox');
  const color = typeof props.color === 'number' ? parseColor(props.color) : null;
  let content = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox.join(' ')}">`;
  function draw(child, level) {
    claim(child, ctx, level);
    const tag = svgShapes.get(child.name);
    if (!tag) {
      unsupportedSvg(child.name);
      return;
    }
    const p = child.props ?? {};
    content += `<${tag}`;
    const gradient = tag === 'linearGradient' || tag === 'radialGradient';
    if (gradient) {
      if (!svgId(p.name)) throw new Error('Invalid SVG gradient id');
      content += ` id="${p.name}" gradientUnits="${p.gradientUnits === 1 ? 'userSpaceOnUse' : 'objectBoundingBox'}"`;
    }
    if (tag === 'polygon' || tag === 'polyline') {
      const points = Array.isArray(p.points) ? p.points.join(' ') : p.points;
      if (typeof points !== 'string' || points.length > 65536 || !/^[Ee0-9.,+\s-]*$/.test(points)) throw new Error('Invalid SVG points');
      content += ` points="${points}"`;
    }
    for (const key of ['x', 'y', 'width', 'height', 'rx', 'ry', 'cx', 'cy', 'r', 'fx', 'fy', 'x1', 'x2', 'y1', 'y2', 'strokeWidth', 'strokeOpacity', 'fillOpacity', 'opacity']) {
      const v = key === 'r' && tag === 'radialGradient' ? p.rx ?? p.r : p[key];
      if (v == null) continue;
      if (typeof v !== 'number' && typeof v !== 'string') throw new Error(`Invalid SVG ${key}`);
      const percent = typeof v === 'string' && v.endsWith('%');
      const n = Number(percent ? v.slice(0, -1) : v);
      if (!Number.isFinite(n) || Math.abs(n) > 1e6) throw new Error(`Invalid SVG ${key}`);
      content += ` ${key.replace(/[A-Z]/g, c => '-' + c.toLowerCase())}="${n}${percent ? '%' : ''}"`;
    }
    for (const key of ['fill', 'stroke']) {
      if (!Array.isArray(p.propList) || !p.propList.includes(key)) continue;
      const brush = p[key];
      const paint = brush == null ? 'none' : brush.type === 2 ? color ?? '#000000' :
        brush.type === 1 && svgId(brush.brushRef) ? `url(#${brush.brushRef})` :
        brush.type === 0 && typeof brush.payload === 'number' ? parseColor(brush.payload) : null;
      if (!paint) unsupportedSvg(`${key} brush`);
      content += ` ${key}="${paint ?? 'none'}"`;
    }
    if (p.fillRule === 0) content += ' fill-rule="evenodd"';
    if (p.strokeLinecap === 1 || p.strokeLinecap === 2) content += ` stroke-linecap="${p.strokeLinecap === 1 ? 'round' : 'square'}"`;
    if (p.strokeLinejoin === 1 || p.strokeLinejoin === 2) content += ` stroke-linejoin="${p.strokeLinejoin === 1 ? 'round' : 'bevel'}"`;
    const matrix = gradient ? p.gradientTransform : p.matrix;
    if (Array.isArray(matrix) && matrix.length === 6 && matrix.every(Number.isFinite)) {
      content += ` ${gradient ? 'gradientTransform' : 'transform'}="matrix(${matrix.join(' ')})"`;
    }
    if (tag === 'path') {
      if (typeof p.d !== 'string' || p.d.length > 65536 || !/^[MmLlHhVvCcSsQqTtAaZzEe0-9.,+\s-]*$/.test(p.d)) throw new Error('Invalid SVG path');
      content += ` d="${p.d}"`;
    }
    if (content.length > 262144) throw new Error('Clay SVG exceeds 256 KiB');
    content += '>';
    if (gradient) {
      const stops = p.gradient ?? [];
      if (!Array.isArray(stops) || stops.length > 2048 || stops.length % 2) throw new Error('Invalid SVG stops');
      for (let i = 0; i < stops.length; i += 2) {
        const argb = stops[i + 1];
        if (!Number.isFinite(stops[i]) || !Number.isInteger(argb)) throw new Error('Invalid SVG stop');
        content += `<stop offset="${clampUnit(stops[i])}" stop-color="${parseColor(argb | 0xff000000)}" stop-opacity="${(argb >>> 24) / 255}"/>`;
      }
    }
    for (const nested of child.children ?? []) draw(nested, level + 1);
    content += `</${tag}>`;
  }
  for (const child of node.children ?? []) draw(child, depth + 1);
  if (content.length > 262144) throw new Error('Clay SVG exceeds 256 KiB');
  return content + '</svg>';
}

function resolveKind(name, props) {
  if (name === 'RNSVGSvgView' || name === 'RNSVGSvgViewAndroid') return 'svg';
  if (RAW_TEXT_NAMES.has(name)) return 'raw-text';
  if (TEXT_NAMES.has(name)) return 'text';
  if (SCROLL_NAMES.has(name)) return 'scroll-view';
  if (IMAGE_NAMES.has(name)) return 'image';
  if (INPUT_SINGLE_NAMES.has(name)) return 'input';
  if (INPUT_MULTI_NAMES.has(name)) return 'textarea';
  if (INPUT_GENERIC_NAMES.has(name)) return props.multiline === true ? 'textarea' : 'input';
  return 'view';
}

function isHorizontalScroll(name, props) {
  if (props.horizontal === true || name === 'AndroidHorizontalScrollView') return true;
  if (props.horizontal === false) return false;
  if (props.flexDirection === 'row' || props.flexDirection === 'row-reverse') return true;
  if (props.alwaysBounceHorizontal === true && props.alwaysBounceVertical !== true) return true;
  return false;
}

function buildStyle(name, kind, props, ctx) {
  if (kind === 'raw-text') return '';

  const declarations = [];
  const decl = (prop, val) => {
    if (typeof val !== 'string' || !val || UNSAFE_CSS_RE.test(val)) return;
    declarations.push(`${prop}:${val}`);
  };

  if (kind === 'text' && ctx.inText) {
    const bg = parseColor(props.backgroundColor);
    if (bg !== null) decl('background-color', bg);
    const opacity = finiteNumber(props.opacity, 10);
    if (opacity !== null) decl('opacity', formatNum(clampUnit(opacity)));
    if (typeof props.direction === 'string' && DIRECTIONS.has(props.direction)) {
      decl('direction', props.direction);
    }
    emitTypography(decl, props, kind, raw => declarations.push(raw));
    return declarations.join(';');
  }

  const isContainer = kind === 'view' || kind === 'scroll-view';
  const inactive = (name === 'RNSScreen' || name === 'RNSModalScreen') && props.activityState === 0;
  const hidden = props.display === 'none';

  if (isContainer) {
    decl('display', hidden ? 'none' : kind === 'scroll-view' ? 'linear' : 'flex');
    const dir = typeof props.flexDirection === 'string' && FLEX_DIRECTIONS.has(props.flexDirection)
      ? props.flexDirection
      : (name === 'RCTScrollContentView' && ctx.scrollHorizontal ? 'row' : 'column');
    decl('flex-direction', dir);
  } else if (hidden) {
    decl('display', 'none');
  }

  const flex = finiteNumber(props.flex);
  const explicitGrow = finiteNumber(props.flexGrow);
  const explicitShrink = finiteNumber(props.flexShrink);
  const explicitBasis = formatLength(props.flexBasis, {nonNegative: true, allowAuto: true});

  const flexGrow = explicitGrow !== null ? Math.max(0, explicitGrow) : (flex !== null && flex > 0 ? flex : null);
  const flexShrink = explicitShrink !== null
    ? Math.max(0, explicitShrink)
    : (flex !== null ? (flex > 0 ? 1 : (flex < 0 ? -flex : 0)) : 0);
  const flexBasis = explicitBasis !== null ? explicitBasis : (flex !== null && flex > 0 ? '0px' : null);

  if (flexGrow !== null) decl('flex-grow', formatNum(flexGrow));
  decl('flex-shrink', formatNum(flexShrink));
  if (flexBasis !== null) decl('flex-basis', flexBasis);

  decl('box-sizing', 'border-box');

  const position = typeof props.position === 'string' && POSITIONS.has(props.position)
    ? POSITIONS.get(props.position)
    : 'relative';
  decl('position', position);

  if (isContainer) {
    if (typeof props.flexWrap === 'string' && FLEX_WRAPS.has(props.flexWrap)) {
      decl('flex-wrap', props.flexWrap);
    }
    const justify = typeof props.justifyContent === 'string' && JUSTIFY_CONTENT.has(props.justifyContent)
      ? props.justifyContent
      : 'flex-start';
    decl('justify-content', justify);
    if (typeof props.alignItems === 'string' && ALIGN_ITEMS.has(props.alignItems)) {
      decl('align-items', props.alignItems);
    }
    if (typeof props.alignContent === 'string' && ALIGN_CONTENT.has(props.alignContent)) {
      decl('align-content', props.alignContent);
    }
    const gap = formatLength(props.gap, {nonNegative: true});
    const rowGap = formatLength(props.rowGap, {nonNegative: true});
    const columnGap = formatLength(props.columnGap, {nonNegative: true});
    if (gap !== null && rowGap === null && columnGap === null) {
      decl('gap', gap);
    } else {
      const r = rowGap ?? gap;
      const c = columnGap ?? gap;
      if (r !== null) decl('row-gap', r);
      if (c !== null) decl('column-gap', c);
    }
  }

  if (typeof props.alignSelf === 'string' && ALIGN_SELF.has(props.alignSelf)) {
    decl('align-self', props.alignSelf);
  }

  emitInsets(decl, props);

  const width = formatLength(props.width, {nonNegative: true, allowAuto: true});
  const height = formatLength(props.height, {nonNegative: true, allowAuto: true});
  const minWidth = formatLength(props.minWidth, {nonNegative: true, allowAuto: true});
  const minHeight = formatLength(props.minHeight, {nonNegative: true, allowAuto: true});
  const maxWidth = formatLength(props.maxWidth, {nonNegative: true, allowAuto: true, allowNone: true});
  const maxHeight = formatLength(props.maxHeight, {nonNegative: true, allowAuto: true, allowNone: true});
  if (width !== null) decl('width', width);
  if (height !== null) decl('height', height);
  if (minWidth !== null) decl('min-width', minWidth);
  if (minHeight !== null) decl('min-height', minHeight);
  if (maxWidth !== null) decl('max-width', maxWidth);
  if (maxHeight !== null) decl('max-height', maxHeight);

  const aspectRatio = parseAspectRatio(props.aspectRatio);
  if (aspectRatio !== null) decl('aspect-ratio', aspectRatio);

  emitEdges(decl, 'margin', resolveEdges(props, 'margin', {allowAuto: true}));
  emitEdges(decl, 'padding', resolveEdges(props, 'padding', {nonNegative: true}));

  const bg = parseColor(props.backgroundColor);
  if (bg !== null) decl('background-color', bg);

  emitBorders(decl, props);

  const outlineWidth = formatLength(props.outlineWidth, {nonNegative: true});
  if (outlineWidth !== null) decl('outline-width', outlineWidth);
  if (typeof props.outlineStyle === 'string' && BORDER_STYLES.has(props.outlineStyle)) {
    decl('outline-style', props.outlineStyle);
  }
  const outlineColor = parseColor(props.outlineColor);
  if (outlineColor !== null) decl('outline-color', outlineColor);

  const boxShadow = parseBoxShadows(props);
  if (boxShadow !== null) decl('box-shadow', boxShadow);

  if (typeof props.overflow === 'string' && OVERFLOWS.has(props.overflow)) {
    decl('overflow', props.overflow);
  }

  const opacity = finiteNumber(props.opacity, 10);
  if (opacity !== null) decl('opacity', formatNum(clampUnit(opacity)));

  const zIndex = finiteNumber(props.zIndex, 2147483647);
  if (zIndex !== null && Number.isInteger(zIndex)) decl('z-index', String(zIndex));

  if (inactive) decl('visibility', 'hidden');
  else if (typeof props.visibility === 'string' && VISIBILITIES.has(props.visibility)) {
    decl('visibility', props.visibility);
  }

  if (typeof props.direction === 'string' && DIRECTIONS.has(props.direction)) {
    decl('direction', props.direction);
  }

  if (inactive) decl('pointer-events', 'none');
  else if (typeof props.pointerEvents === 'string' && POINTER_EVENTS.has(props.pointerEvents)) {
    decl('pointer-events', props.pointerEvents);
  }

  const {transform, perspective} = parseTransform(props.transform);
  if (perspective !== null) decl('perspective', perspective);
  if (transform !== null) decl('transform', transform);

  const transformOrigin = parseTransformOrigin(props.transformOrigin);
  if (transformOrigin !== null) decl('transform-origin', transformOrigin);

  if (kind === 'text' || kind === 'input' || kind === 'textarea') {
    emitTypography(decl, props, kind, raw => declarations.push(raw));
  }

  return declarations.join(';');
}

function buildAttrs(name, kind, props, ctx) {
  if (kind === 'raw-text') {
    const text = typeof props.text === 'string'
      ? props.text
      : (typeof props.text === 'number' && Number.isFinite(props.text) ? String(props.text) : '');
    return {text};
  }

  if (kind === 'image') {
    const mode = typeof props.resizeMode === 'string' && IMAGE_MODES.has(props.resizeMode)
      ? IMAGE_MODES.get(props.resizeMode)
      : 'aspectFill';
    return {mode};
  }

  const attrs = {};

  if (kind === 'scroll-view') {
    const horizontal = isHorizontalScroll(name, props);
    attrs['scroll-orientation'] = horizontal ? 'horizontal' : 'vertical';
    if (horizontal) attrs['scroll-x'] = true;
    else attrs['scroll-y'] = true;
    if (props.scrollEnabled === false) attrs['enable-scroll'] = false;
    if (typeof props.nestedScrollEnabled === 'boolean') attrs['enable-nested-scroll'] = props.nestedScrollEnabled;
    if (props.bounces === false) attrs.bounces = false;
    const throttle = finiteNumber(props.scrollEventThrottle, 60000);
    if (throttle !== null && throttle >= 0) attrs['scroll-event-throttle'] = Math.round(throttle);
    const showBar = horizontal ? props.showsHorizontalScrollIndicator : props.showsVerticalScrollIndicator;
    if (typeof showBar === 'boolean') attrs['enable-scrollbar'] = showBar;
    const offset = finiteNumber(horizontal ? props.contentOffset?.x : props.contentOffset?.y);
    if (offset !== null && offset > 0) attrs['initial-scroll-offset'] = Math.round(offset * 10000) / 10000;
  } else if (kind === 'input' || kind === 'textarea') {
    const value = typeof props.text === 'string'
      ? props.text
      : (typeof props.value === 'string'
        ? props.value
        : (typeof props.defaultValue === 'string' ? props.defaultValue : null));
    if (value !== null) attrs.value = value;
    if (typeof props.placeholder === 'string') attrs.placeholder = props.placeholder;
    if (props.editable === false) attrs.disabled = true;
    if (Number.isInteger(props.maxLength) && props.maxLength >= 0) {
      attrs.maxlength = Math.min(props.maxLength, 1_048_576);
    }
    if (kind === 'input') {
      if (props.secureTextEntry === true) {
        attrs.type = 'password';
      } else if (typeof props.keyboardType === 'string' && KEYBOARD_TYPES.has(props.keyboardType)) {
        attrs.type = KEYBOARD_TYPES.get(props.keyboardType);
      }
    } else if (Number.isInteger(props.numberOfLines) && props.numberOfLines >= 1) {
      attrs.maxlines = Math.min(props.numberOfLines, 256);
    }
    if (typeof props.returnKeyType === 'string' && CONFIRM_TYPES.has(props.returnKeyType)) {
      attrs['confirm-type'] = props.returnKeyType;
    }
    if (props.autoFocus === true) attrs.focus = true;
    if (props.showSoftInputOnFocus === false) attrs['show-soft-input-onfocus'] = false;
  } else if (kind === 'text' && !ctx.inText) {
    if (Number.isInteger(props.numberOfLines) && props.numberOfLines >= 1) {
      attrs['text-maxline'] = String(Math.min(props.numberOfLines, 10000));
    }
    if (props.selectable === true) attrs['text-selection'] = true;
  }

  if (typeof props.accessibilityLabel === 'string' && props.accessibilityLabel.length > 0) {
    attrs['accessibility-label'] = props.accessibilityLabel;
  }

  return attrs;
}

function claim(node, ctx, depth) {
  if (depth > MAX_DEPTH) throw new RangeError('RN Fabric tree exceeds maximum depth');
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    throw new TypeError('Invalid RN Fabric node');
  }
  if (!Number.isInteger(node.tag)) {
    throw new TypeError(`Invalid RN Fabric node tag: ${node.tag}`);
  }
  if (ctx.tags.has(node.tag) || ctx.tags.size >= 8192) throw new Error('Duplicate tag or too many Clay nodes');
  ctx.tags.add(node.tag);
}

function mapNode(node, ctx, depth) {
  claim(node, ctx, depth);
  const name = typeof node.name === 'string' ? node.name : 'RCTView';
  const props = node.props && typeof node.props === 'object' && !Array.isArray(node.props) ? node.props : {};
  const kind = resolveKind(name, props);
  const style = buildStyle(name, kind, props, ctx);
  const attrs = buildAttrs(name, kind, props, ctx);
  const click = props.onClick === true || typeof props.onClick === 'function';
  const pointer = Object.keys(props).some(key => /^on(Pointer(Down|Up|Move|Cancel)|(Got|Lost)PointerCapture)(Capture)?$/.test(key) && props[key]) ? {pointer: true} : {};
  if (kind === 'raw-text' && Buffer.byteLength(attrs.text) > 65536) throw new Error('Clay text exceeds 64 KiB');
  if (kind === 'svg') {
    attrs.content = svgContent(node, ctx, depth);
    return {tag: node.tag, kind, style, attrs, click, ...pointer, children: []};
  }
  const childCtx = {
    tags: ctx.tags,
    budget: ctx.budget,
    inText: ctx.inText || kind === 'text',
    scrollHorizontal: kind === 'scroll-view' ? isHorizontalScroll(name, props) : false,
  };
  const rawChildren = Array.isArray(node.children) ? node.children : [];
  const children = rawChildren.map(child => mapNode(child, childCtx, depth + 1));
  const result = {tag: node.tag, kind, style, attrs, click, ...pointer, children};
  if (kind === 'input' || kind === 'textarea') {
    result.eventCount = props.mostRecentEventCount ?? 0;
    result.submit = props.submitBehavior === 'submit' ? 'submit'
      : kind === 'textarea' && props.submitBehavior !== 'blurAndSubmit' ? 'newline' : 'blurAndSubmit';
  }
  if (kind === 'image' && props.source?.length === 1) {
    const source = props.source[0];
    if (typeof source?.uri === 'string' && !source.headers && !source.body && (!source.method || source.method === 'GET') &&
        (source.uri.startsWith('file:///assets/') || /^unikit-image:[a-f0-9]{32}$/.test(source.uri))) result.uri = source.uri;
  }
  return result;
}

export function clayTree(tree) {
  if (!Array.isArray(tree)) throw new TypeError('clayTree expects an array of RN Fabric nodes');
  const root = {tags: new Set(), budget: {pixels: 16777216}, inText: false, scrollHorizontal: false};
  return tree.map(node => mapNode(node, root, 1));
}
