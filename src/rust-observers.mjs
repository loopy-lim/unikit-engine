export function createObservers({current, parent, box, measuring, enqueue, now}) {
  let viewport = [0, 0, 0, 0], scale = 1;
  function channel(idKey) {
    const targets = new Set();
    let notify, records = [], scheduled = false, instance;
    function push(entry) {
      records.push(entry);
      if (scheduled) return;
      scheduled = true;
      enqueue(() => {
        scheduled = false;
        if (records.length && notify) notify(false);
      });
    }
    function remove(id, token) {
      for (const target of targets) {
        if (target[idKey] === id && (!token || token === target)) targets.delete(target);
      }
      records = records.filter(r => r[idKey] !== id || (token && r.targetInstanceHandle !== token.targetShadowNode.handle));
    }
    const api = {
      connect(callback, resolve) { notify = callback; instance = resolve; },
      disconnect() { targets.clear(); records = []; notify = instance = undefined; },
      takeRecords() { const batch = records; records = []; return batch; },
    };
    return {api, targets, push, remove, resolve: handle => instance(handle)};
  }
  const sizes = channel('resizeObserverId');
  const intersections = channel('intersectionObserverId');
  const mutations = channel('mutationObserverId');

  function observe(channel, options, update) {
    const state = {...options};
    channel.targets.add(state);
    if (!measuring()) update(state);
    return state;
  }
  function edge(props, key, side, dimension) {
    const horizontal = side === 'Left' || side === 'Right';
    const value = key === 'border' ? props[`border${side}Width`] ?? props.borderWidth :
      props[`padding${side}`] ?? props[horizontal ? 'paddingHorizontal' : 'paddingVertical'] ?? props.padding;
    if (typeof value === 'string' && value.endsWith('%')) return Math.max(0, parseFloat(value) * dimension / 100 || 0);
    return Number.isFinite(value) ? Math.max(0, value) : 0;
  }
  function resize(state) {
    const node = current(state.targetShadowNode);
    if (!node || !box(node)) return;
    const [, , width, height] = box(node);
    const parentWidth = box(parent(node))?.[2] ?? viewport[2];
    const props = node.props ?? {};
    const sides = ['Top', 'Right', 'Bottom', 'Left'];
    const padding = sides.map(side => edge(props, 'padding', side, parentWidth));
    const inset = sides.map((side, i) => padding[i] + edge(props, 'border', side));
    const borderBoxSize = [width, height];
    const contentBoxSize = [Math.max(0, width - inset[1] - inset[3]), Math.max(0, height - inset[0] - inset[2])];
    const devicePixelContentBoxSize = contentBoxSize.map(v => Math.round(v * scale));
    const selected = state.box === 'border-box' ? borderBoxSize : state.box === 'device-pixel-content-box' ? devicePixelContentBoxSize : contentBoxSize;
    if (selected.every((v, i) => state.last?.[i] === v)) return;
    state.last = selected;
    sizes.push({resizeObserverId: state.resizeObserverId, targetInstanceHandle: node.handle,
      contentRect: [padding[3], padding[0], ...contentBoxSize], borderBoxSize, contentBoxSize, devicePixelContentBoxSize});
  }
  function clip(a, b) {
    const x = Math.max(a[0], b[0]), y = Math.max(a[1], b[1]);
    const w = Math.min(a[0] + a[2], b[0] + b[2]) - x, h = Math.min(a[1] + a[3], b[1] + b[3]) - y;
    return w > 0 && h > 0 ? [x, y, w, h] : [0, 0, 0, 0];
  }
  function expand(rect, margin) {
    if (!margin) return rect.slice();
    const [t, r = t, b = t, l = r] = margin.trim().split(/\s+/);
    const [top, right, bottom, left] = [t, r, b, l].map((s, i) =>
      (parseFloat(s) || 0) * (s.endsWith('%') ? rect[i % 2 ? 2 : 3] / 100 : 1));
    return [rect[0] - left, rect[1] - top, Math.max(0, rect[2] + left + right), Math.max(0, rect[3] + top + bottom)];
  }
  function intersect(state) {
    const node = current(state.targetShadowNode);
    const root = state.rootShadowNode && current(state.rootShadowNode);
    if (!node || !box(node) || (state.rootShadowNode && (!root || !box(root)))) return;
    const targetRect = box(node).slice();
    const rootRect = expand(root ? box(root) : viewport, state.rootMargin);
    let intersectionRect = clip(rootRect, targetRect), ancestor = parent(node);
    for (; ancestor && ancestor !== root; ancestor = parent(ancestor)) {
      if (box(ancestor) && (ancestor.name === 'RCTScrollView' || ancestor.name === 'AndroidHorizontalScrollView' ||
          ['scroll', 'hidden'].includes(ancestor.props?.overflow))) intersectionRect = clip(intersectionRect, box(ancestor));
    }
    if (root && root !== ancestor) intersectionRect = [0, 0, 0, 0];
    const area = intersectionRect[2] * intersectionRect[3];
    const level = (rect, thresholds) => area && thresholds ? thresholds.filter(t => t <= area / (rect[2] * rect[3])).length : 0;
    const target = level(targetRect, state.thresholds ?? [0]), container = level(rootRect, state.rootThresholds);
    if (state.target === target && state.container === container) return;
    state.target = target;
    state.container = container;
    intersections.push({intersectionObserverId: state.intersectionObserverId, targetInstanceHandle: node.handle,
      targetRect, rootRect, intersectionRect, isIntersectingAboveThresholds: !!(target || container), time: now()});
  }
  function mutation(state, initial) {
    const root = current(state.targetShadowNode);
    if (!root) return;
    const next = new Map();
    function visit(node) {
      const prior = state.tree?.get(node.handle);
      const children = new Map(node.children.map(child => [child.handle, mutations.resolve(child.handle)]));
      next.set(node.handle, children);
      if (!initial && prior) {
        const removedNodes = [], addedNodes = [];
        const retained = [...prior.keys()].filter(key => children.has(key));
        let i = 0;
        for (const [key, child] of prior) if (!children.has(key)) removedNodes.push(child);
        for (const [key, child] of children) {
          if (!prior.has(key)) addedNodes.push(child);
          else if (key !== retained[i++]) { removedNodes.push(prior.get(key)); addedNodes.push(child); }
        }
        if (removedNodes.length || addedNodes.length) mutations.push({mutationObserverId: state.mutationObserverId,
          target: mutations.resolve(node.handle), removedNodes, addedNodes});
      }
      if (state.subtree) for (const child of node.children) visit(child);
    }
    visit(root);
    state.tree = next;
  }
  const modules = {
    NativeReactNativeFeatureFlagsCxx: {
      enableIntersectionObserverByDefault: () => true,
      enableResizeObserverByDefault: () => true,
      enableMutationObserverByDefault: () => true,
    },
    NativeResizeObserverCxx: {...sizes.api, observe: options => observe(sizes, options, resize), unobserve: sizes.remove},
    NativeIntersectionObserverCxx: {...intersections.api, observeV2: options => observe(intersections, options, intersect), unobserveV2: intersections.remove},
    NativeMutationObserverCxx: {...mutations.api, observe(options) {
      for (const state of mutations.targets) {
        if (state.mutationObserverId === options.mutationObserverId && state.targetShadowNode.handle === options.targetShadowNode.handle) mutations.targets.delete(state);
      }
      const state = {...options};
      mutations.targets.add(state);
      mutation(state, true);
    }, unobserveAll: mutations.remove},
  };
  return {
    modules,
    size(width, height, ratio) { viewport = [0, 0, width, height]; scale = ratio; },
    commit() { for (const state of mutations.targets) mutation(state, false); },
    layout(scrollOnly = false) {
      if (!scrollOnly) for (const state of sizes.targets) resize(state);
      for (const state of intersections.targets) intersect(state);
    },
    close() { for (const channel of [sizes, intersections, mutations]) channel.api.disconnect(); },
  };
}
