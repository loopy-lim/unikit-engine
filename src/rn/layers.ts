type Node = object;
type Props = Record<string, unknown> & {nativeID?: string};
type ColorSpec = object;
type DynamicColorMarker = {__unikitDynamicColor: ColorSpec};
type Fabric = {
  createNode(tag: number, name: string, root: number, props: Props | null, handle: object): Node;
  cloneNodeWithNewProps(node: Node, props: Props): Node;
  cloneNodeWithNewChildren(node: Node): Node;
  cloneNodeWithNewChildrenAndProps(node: Node, props: Props): Node;
  createChildSet(root: number): object;
  appendChild(parent: Node, child: Node): void;
  appendChildToSet(set: object, child: Node): void;
  completeRoot(root: number, set: object): void;
  setNativeProps?(node: Node, props: Props): void;
  attachScrollValue?(tag: number, value: {setValue(n: number): void}): {detach(): void};
};
type NativeDOMModule = {
  setNativeProps?: (node: Node, props: Props) => void;
};

export const overlayID = 'unikit:root-overlay';
const DYNAMIC_COLOR_KEY = '__unikitDynamicColor';

const manager: Fabric = require('unikit:fabric').getFabricUIManager();
const {
  createNode,
  cloneNodeWithNewProps,
  cloneNodeWithNewChildren,
  cloneNodeWithNewChildrenAndProps,
  createChildSet,
  appendChild,
  appendChildToSet,
  completeRoot,
  setNativeProps,
} = manager;

const platformColors = require('unikit:platform-colors') as {
  extractDynamicColor(value: unknown): ColorSpec | null;
  resolveDynamicColor(spec: ColorSpec): number | null;
};

const styleAttributes = require('unikit:style-attributes') as {
  colorAttribute?: {process?: (value: unknown) => unknown} | boolean;
};

if (styleAttributes.colorAttribute && typeof styleAttributes.colorAttribute === 'object' &&
    typeof styleAttributes.colorAttribute.process === 'function') {
  const originalProcess = styleAttributes.colorAttribute.process;
  styleAttributes.colorAttribute.process = (value: unknown) => {
    const spec = platformColors.extractDynamicColor(value);
    if (spec) return {[DYNAMIC_COLOR_KEY]: spec};
    return originalProcess(value);
  };
}

if (manager.attachScrollValue && !require('react-native').TurboModuleRegistry.get('NativeAnimatedModule')) {
  const animated = require('unikit:animated').default;
  const attach = animated.attachNativeEvent;
  animated.attachNativeEvent = (view: object, name: string, mapping: any[]) => {
    const y = mapping[0]?.nativeEvent?.contentOffset?.y;
    if (name === 'onScroll' && y?.setValue) {
      const tag = require('react-native').findNodeHandle(view);
      if (tag != null) return manager.attachScrollValue!(tag, y);
    }
    return attach(view, name, mapping);
  };
}

const overlays = new WeakSet<Node>();
const descendants = new WeakMap<Node, Node[]>();
const dynamicProps = new WeakMap<Node, Map<string, ColorSpec>>();
const nativeOverrides = new WeakMap<Node, Props>();
const nodeChildren = new WeakMap<Node, Node[]>();
const parentOf = new WeakMap<Node, Node>();
const hasDynamicTree = new WeakSet<Node>();
const nodeVersion = new WeakMap<Node, number>();
const refreshed = new WeakMap<Node, {version: number; node: Node}>();
const childSets = new WeakMap<object, Node[]>();
const committedRoots = new Map<number, Node[]>();
let schemeVersion = 0;

function isMarker(value: unknown): value is DynamicColorMarker {
  return value !== null && typeof value === 'object' && Object.hasOwn(value, DYNAMIC_COLOR_KEY);
}

function resolveColorMap(map: Map<string, ColorSpec>): Props {
  const out: Props = {};
  for (const [key, spec] of map) {
    out[key] = platformColors.resolveDynamicColor(spec);
  }
  return out;
}

function stripProps(props: Props | null | undefined) {
  if (!props || typeof props !== 'object') {
    return {clean: props, found: null as Map<string, ColorSpec> | null, keys: null as string[] | null};
  }
  let clean: Props | null = null;
  let found: Map<string, ColorSpec> | null = null;
  const keys = Object.keys(props);
  for (const key of keys) {
    const value = props[key];
    if (isMarker(value)) {
      clean ??= {...props};
      found ??= new Map();
      const spec = value[DYNAMIC_COLOR_KEY];
      found.set(key, spec);
      clean[key] = platformColors.resolveDynamicColor(spec);
    }
  }
  return {clean: clean ?? props, found, keys};
}

function mergeDynamicMap(previous: Node, found: Map<string, ColorSpec> | null, keys: string[] | null) {
  const prev = dynamicProps.get(previous);
  if (!prev && !found) return null;
  const merged = prev ? new Map(prev) : new Map<string, ColorSpec>();
  if (keys) {
    for (const key of keys) {
      if (!found?.has(key)) merged.delete(key);
    }
  }
  if (found) {
    for (const [key, spec] of found) merged.set(key, spec);
  }
  return merged.size ? merged : null;
}

function mergeNativeOverrides(
  previous: Node,
  clean: Props | null | undefined,
  found: Map<string, ColorSpec> | null,
  keys: string[] | null,
  isDirectNative: boolean,
): Props | null {
  const prev = nativeOverrides.get(previous);
  if (!prev && !isDirectNative) return null;
  const next: Props = prev ? {...prev} : {};
  if (keys) {
    for (const key of keys) {
      if (isDirectNative && !found?.has(key) && clean) next[key] = clean[key];
      else delete next[key];
    }
  }
  return Object.keys(next).length ? next : null;
}

function injectStaleProps(
  previous: Node,
  merged: Map<string, ColorSpec> | null,
  overrides: Props | null,
  clean: Props | null | undefined,
  keys: string[] | null,
): Props {
  const base = clean && typeof clean === 'object' ? clean : {};
  const stale = nodeVersion.get(previous) !== schemeVersion;
  if (!stale && !overrides) return base;
  const keySet = keys ? new Set(keys) : null;
  let next: Props | null = null;
  if (overrides) {
    for (const [key, value] of Object.entries(overrides)) {
      if (keySet?.has(key)) continue;
      next ??= {...base};
      next[key] = value;
    }
  }
  if (stale && merged) {
    for (const [key, spec] of merged) {
      if (keySet?.has(key)) continue;
      next ??= {...base};
      next[key] = platformColors.resolveDynamicColor(spec);
    }
  }
  return next ?? base;
}

function refreshOverlays(list: Node[] | undefined) {
  if (!list) return undefined;
  return list.map(item => ensureFresh(item));
}

function hasAnyDynamic(list: Node[] | undefined) {
  return Boolean(list?.some(item => hasDynamicTree.has(item)));
}

function markAncestorsDynamic(node: Node) {
  let cursor: Node | undefined = node;
  while (cursor) {
    hasDynamicTree.add(cursor);
    cursor = parentOf.get(cursor);
  }
}

function latestNode(node: Node): Node {
  let current = node;
  const seen = new Set<Node>();
  while (!seen.has(current)) {
    seen.add(current);
    const entry = refreshed.get(current);
    if (!entry || entry.node === current) break;
    current = entry.node;
  }
  return current;
}

function copyMeta(
  previous: Node,
  next: Node,
  merged: Map<string, ColorSpec> | null,
  overrides: Props | null,
  kids: Node[] | undefined,
  layers: Node[] | undefined,
) {
  if (overlays.has(previous)) overlays.add(next);
  if (layers?.length) descendants.set(next, layers);
  if (merged) dynamicProps.set(next, merged);
  if (overrides) nativeOverrides.set(next, overrides);
  if (kids) {
    nodeChildren.set(next, kids);
    for (const kid of kids) parentOf.set(kid, next);
  }
  if (merged || hasAnyDynamic(kids) || hasAnyDynamic(layers)) hasDynamicTree.add(next);
  nodeVersion.set(next, schemeVersion);
  return next;
}

function ensureFresh(node: Node): Node {
  if (!hasDynamicTree.has(node) || nodeVersion.get(node) === schemeVersion) return node;
  const cached = refreshed.get(node);
  if (cached && cached.version === schemeVersion) return cached.node;

  const dyn = dynamicProps.get(node) ?? null;
  const overrides = nativeOverrides.get(node) ?? null;
  const kids = nodeChildren.get(node);
  const layers = descendants.get(node);
  const hasDynamicKids = hasAnyDynamic(kids);
  let updatedProps: Props | null = null;
  if (dyn || overrides) {
    updatedProps = {...(overrides ?? {}), ...(dyn ? resolveColorMap(dyn) : {})};
  }

  let next: Node;
  let nextKids = kids;
  if (hasDynamicKids && kids) {
    next = updatedProps ? cloneNodeWithNewChildrenAndProps(node, updatedProps) : cloneNodeWithNewChildren(node);
    nextKids = kids.map(kid => ensureFresh(kid));
    for (const kid of nextKids) appendChild(next, kid);
  } else if (updatedProps) {
    next = cloneNodeWithNewProps(node, updatedProps);
  } else {
    next = node;
  }

  const nextLayers = refreshOverlays(layers);
  if (next !== node) {
    copyMeta(node, next, dyn, overrides, nextKids, nextLayers);
  } else {
    if (nextLayers) descendants.set(node, nextLayers);
    nodeVersion.set(node, schemeVersion);
  }
  refreshed.set(node, {version: schemeVersion, node: next});
  return next;
}

function applySetNativeProps(node: Node, props: Props, forward: (target: Node, clean: Props) => void) {
  const {clean, found, keys} = stripProps(props);
  const targets = [node];
  const fresh = latestNode(node);
  if (fresh !== node) targets.push(fresh);
  for (const target of targets) {
    const merged = mergeDynamicMap(target, found, keys);
    const overrides = mergeNativeOverrides(target, clean as Props | null, found, keys, true);
    if (merged) {
      dynamicProps.set(target, merged);
      markAncestorsDynamic(target);
    } else {
      dynamicProps.delete(target);
      if (!hasAnyDynamic(nodeChildren.get(target)) && !hasAnyDynamic(descendants.get(target))) {
        hasDynamicTree.delete(target);
      }
    }
    if (overrides) nativeOverrides.set(target, overrides);
    else nativeOverrides.delete(target);
  }
  forward(fresh, clean as Props);
}

manager.createNode = (tag, name, root, props, handle) => {
  const {clean, found} = stripProps(props);
  const node = createNode(tag, name, root, clean as Props | null, handle);
  if (props?.nativeID === overlayID) overlays.add(node);
  if (found) {
    dynamicProps.set(node, found);
    hasDynamicTree.add(node);
  }
  nodeVersion.set(node, schemeVersion);
  return node;
};

manager.cloneNodeWithNewProps = (previous, props) => {
  const {clean, found, keys} = stripProps(props);
  const merged = mergeDynamicMap(previous, found, keys);
  const overrides = mergeNativeOverrides(previous, clean as Props | null, found, keys, false);
  const finalProps = injectStaleProps(previous, merged, overrides, clean, keys);
  const kids = nodeChildren.get(previous);
  const layers = refreshOverlays(descendants.get(previous));
  const staleKids = nodeVersion.get(previous) !== schemeVersion && hasAnyDynamic(kids);

  let next: Node;
  let nextKids = kids;
  if (staleKids && kids) {
    next = cloneNodeWithNewChildrenAndProps(previous, finalProps);
    nextKids = kids.map(kid => ensureFresh(kid));
    for (const kid of nextKids) appendChild(next, kid);
  } else {
    next = cloneNodeWithNewProps(previous, finalProps);
  }
  return copyMeta(previous, next, merged, overrides, nextKids, layers);
};

manager.cloneNodeWithNewChildren = previous => {
  const prevDynamic = dynamicProps.get(previous) ?? null;
  const overrides = nativeOverrides.get(previous) ?? null;
  const staleOwn = Boolean(prevDynamic && nodeVersion.get(previous) !== schemeVersion);
  let next: Node;
  if (staleOwn || overrides) {
    const mergedProps: Props = {...(overrides ?? {}), ...(staleOwn && prevDynamic ? resolveColorMap(prevDynamic) : {})};
    next = cloneNodeWithNewChildrenAndProps(previous, mergedProps);
  } else {
    next = cloneNodeWithNewChildren(previous);
  }
  return copyMeta(previous, next, prevDynamic, overrides, undefined, undefined);
};

manager.cloneNodeWithNewChildrenAndProps = (previous, props) => {
  const {clean, found, keys} = stripProps(props);
  const merged = mergeDynamicMap(previous, found, keys);
  const overrides = mergeNativeOverrides(previous, clean as Props | null, found, keys, false);
  const finalProps = injectStaleProps(previous, merged, overrides, clean, keys);
  const next = cloneNodeWithNewChildrenAndProps(previous, finalProps);
  return copyMeta(previous, next, merged, overrides, undefined, undefined);
};

manager.createChildSet = root => {
  const set = createChildSet(root);
  childSets.set(set, []);
  return set;
};

manager.appendChild = (parent, child) => {
  const freshChild = ensureFresh(child);
  const isOverlay = overlays.has(freshChild);
  if (!isOverlay) {
    appendChild(parent, freshChild);
    let kids = nodeChildren.get(parent);
    if (!kids) {
      kids = [];
      nodeChildren.set(parent, kids);
    }
    kids.push(freshChild);
    parentOf.set(freshChild, parent);
    if (hasDynamicTree.has(freshChild)) hasDynamicTree.add(parent);
  }
  const nested = descendants.get(freshChild);
  if (!isOverlay && !nested) return;
  const layers = descendants.get(parent) ?? [];
  if (isOverlay) {
    layers.push(freshChild);
    parentOf.set(freshChild, parent);
  }
  if (nested) layers.push(...nested);
  descendants.set(parent, layers);
  if (hasAnyDynamic(layers)) hasDynamicTree.add(parent);
};

manager.appendChildToSet = (set, child) => {
  const freshChild = ensureFresh(child);
  appendChildToSet(set, freshChild);
  const tracked = childSets.get(set);
  tracked?.push(freshChild);
  const layers = descendants.get(freshChild);
  if (layers) {
    for (const layer of layers) {
      const freshLayer = ensureFresh(layer);
      appendChildToSet(set, freshLayer);
      tracked?.push(freshLayer);
    }
  }
};

manager.completeRoot = (root, set) => {
  const roots = childSets.get(set);
  if (roots?.length) committedRoots.set(root, roots);
  else committedRoots.delete(root);
  completeRoot(root, set);
};

if (setNativeProps) {
  manager.setNativeProps = (node, props) => applySetNativeProps(node, props, setNativeProps);
}

const proxyHost = (globalThis as typeof globalThis & {nativeModuleProxy?: {NativeDOMCxx?: NativeDOMModule}}).nativeModuleProxy;
const rawNativeDOM = proxyHost?.NativeDOMCxx;
if (proxyHost && rawNativeDOM && typeof rawNativeDOM.setNativeProps === 'function') {
  const rawDomSetNativeProps = rawNativeDOM.setNativeProps.bind(rawNativeDOM);
  const wrappedDomSetNativeProps = (node: Node, props: Props) =>
    applySetNativeProps(node, props, rawDomSetNativeProps);
  proxyHost.NativeDOMCxx = new Proxy(rawNativeDOM, {
    get(target, prop, receiver) {
      if (prop === 'setNativeProps') return wrappedDomSetNativeProps;
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function recommitDynamicRoots() {
  schemeVersion += 1;
  for (const [rootTag, roots] of committedRoots) {
    if (!roots.some(node => hasDynamicTree.has(node))) continue;
    try {
      const nextSet = createChildSet(rootTag);
      const nextRoots: Node[] = [];
      for (const node of roots) {
        const fresh = ensureFresh(node);
        appendChildToSet(nextSet, fresh);
        nextRoots.push(fresh);
      }
      committedRoots.set(rootTag, nextRoots);
      completeRoot(rootTag, nextSet);
    } catch {
      committedRoots.delete(rootTag);
    }
  }
}

require('react-native').Appearance?.addChangeListener?.(() => {
  recommitDynamicRoots();
});
