export function createFabric(commit, command, inputCommand, access) {
  let root, dispatch, observers, windowSize;
  const edges = ['top', 'right', 'bottom', 'left'];
  function safeArea(width, height, insets) {
    windowSize = {width, height, insets};
  }
  function providerInsets(tag) {
    const {width, height, insets} = windowSize ?? {};
    if (!insets) return {top: 0, right: 0, bottom: 0, left: 0};
    const [x, y, w, h] = rect(tag);
    return {top: Math.min(h, Math.max(0, insets.top - y)), right: Math.min(w, Math.max(0, insets.right - width + x + w)),
      bottom: Math.min(h, Math.max(0, insets.bottom - height + y + h)), left: Math.min(w, Math.max(0, insets.left - x))};
  }
  function safeStyle(props) {
    const metric = props.mode === 'margin' ? 'margin' : 'padding';
    const result = {...props};
    for (const edge of edges) {
      const inset = windowSize.insets[edge], mode = props.edges?.[edge];
      if (!inset || mode === 'off') continue;
      const side = metric + edge[0].toUpperCase() + edge.slice(1);
      const axis = metric + (edge === 'top' || edge === 'bottom' ? 'Vertical' : 'Horizontal');
      const base = props[side] ?? props[axis] ?? props[metric] ?? 0;
      if (Number.isFinite(base)) result[side] = mode === 'maximum' ? Math.max(base, inset) : base + inset;
    }
    return result;
  }
  function observe(factory, enqueue, now) {
    observers = factory({current, parent: node => parents.get(node.tag), box: node => boxes.get(node?.tag),
      measuring: () => measuring, enqueue, now});
    return observers;
  }
  const nodes = new Map();
  const parents = new Map();
  let boxes = new Map();
  let displayed = new Map();
  function capture() {
    const frame = new Map();
    for (const [tag, node] of nodes) {
      frame.set(tag, {handle: node.handle, parent: parents.get(tag)?.handle, click: !!node.props?.onClick,
        source: node.name === 'RCTImageView' ? JSON.stringify(node.props.source) : undefined});
    }
    return frame;
  }
  function presented(tag, frame = displayed) {
    const entry = frame.get(tag);
    return entry && nodes.has(tag) && entry.handle === nodes.get(tag).handle && entry.parent === parents.get(tag)?.handle;
  }
  let contact, captured, lastPointer;
  function emitPointer(node, name, event) {
    const [left, top] = rect(node.tag);
    const {x, y, pointerType} = event;
    const pressed = event.name === 'touchstart' || event.name === 'touchmove';
    dispatch(node.handle, name, {target: node.tag, pointerId: 1, pointerType, isPrimary: true,
      clientX: x, clientY: y, pageX: x, pageY: y, locationX: x - left, locationY: y - top,
      offsetX: x - left, offsetY: y - top, width: 1, height: 1, pressure: pressed ? 0.5 : 0,
      buttons: pressed ? 1 : 0, button: event.name === 'touchmove' ? -1 : 0, timestamp: performance.now()});
  }
  function capturePointer(node) {
    const before = current(captured);
    if (node === before) return;
    captured = node;
    if (before) emitPointer(before, 'topLostPointerCapture', lastPointer);
    if (node && captured === node) emitPointer(node, 'topGotPointerCapture', lastPointer);
  }
  function pointer(event, pointerType, frame = displayed) {
    const name = {touchstart: 'Down', touchmove: 'Move', touchend: 'Up', touchcancel: 'Cancel'}[event.name];
    if (!name || !presented(event.tag, frame) || !Number.isFinite(event.x) || !Number.isFinite(event.y)) return;
    const target = nodes.get(event.tag);
    if (name === 'Down') {
      capturePointer(undefined);
      contact = target;
    } else if (current(contact) !== target) return;
    const end = name === 'Up' || name === 'Cancel';
    lastPointer = {...event, pointerType};
    if (end) contact = undefined;
    emitPointer(current(captured) ?? target, 'topPointer' + name, lastPointer);
    if (end) capturePointer(undefined);
  }
  let previous = new Map();
  let scrolls = new Map();
  const commands = new Map();
  const inputQueue = [];
  const animatedScroll = new Map();
  const visibility = new Map();
  function updateVisibility() {
    for (const [tag, state] of visibility) {
      if (!boxes.has(tag)) continue;
      let viewport = parents.get(tag);
      while (viewport && !scrolls.has(viewport.tag) && parents.get(viewport.tag)?.tag !== root.tag) viewport = parents.get(viewport.tag);
      if (!viewport || !boxes.has(viewport.tag)) continue;
      const [left, top, w, h] = rect(viewport.tag);
      const [x, y, width, height] = rect(tag);
      const dx = x - left, dy = y - top;
      const overlaps = margin => dx + width > -w * margin && dy + height > -h * margin && dx < w * (1 + margin) && dy < h * (1 + margin);
      const mode = overlaps(0) ? 0 : overlaps(1) ? 1 : 2;
      if (state.mode === mode) continue;
      state.mode = mode;
      const pad = mode === 1 ? 1 : 0;
      state.callback({mode, targetRect: {x: dx, y: dy, width, height},
        thresholdRect: {x: -w * pad, y: -h * pad, width: w * (1 + 2 * pad), height: h * (1 + 2 * pad)}});
    }
  }
  const isInput = node => ['RCTSinglelineTextInputView', 'RCTMultilineTextInputView', 'AndroidTextInput'].includes(node?.name);
  function input(tag, name, payload) {
    const node = nodes.get(tag);
    if (isInput(node)) {
      access?.input(node, name);
      dispatch(node.handle, name, {...payload, target: tag});
    }
  }
  const sources = new Map();
  let measuring = false;
  const measurements = [];

  function measure(targets, callback) {
    if (measuring) measurements.push({targets, callback});
    else callback();
  }

  function snapshot(node, parent) {
    nodes.set(node.tag, node);
    parents.set(node.tag, parent);
    return {
      tag: node.tag,
      name: node.name,
      props: (node.name === 'RNCSafeAreaView' || node.name === 'SafeAreaView') && windowSize?.insets ? safeStyle(node.props) : node.props,
      children: node.children.map(child => snapshot(child, node)),
    };
  }

  function redraw() {
    if (!root) return;
    measuring = true;
    nodes.clear();
    parents.clear();
    nodes.set(root.tag, root);
    const tree = root.children.map(child => snapshot(child, root));
    if (contact && !current(contact)) contact = captured = undefined;
    if (captured && !current(captured)) captured = undefined;
    observers?.commit();
    commit(tree);
  }

  const rect = tag => boxes.get(tag) ?? [0, 0, 0, 0];
  function relative(tag, ancestor = parents.get(tag)?.tag) {
    const [x, y, width, height] = rect(tag);
    if (ancestor === undefined) return [x, y, width, height];
    const [left, top] = rect(ancestor);
    let dx = 0, dy = 0;
    while (tag !== ancestor) {
      const transform = nodes.get(tag)?.props?.transform;
      if (Array.isArray(transform)) for (const step of transform) {
        if (Number.isFinite(step?.translateX)) dx -= step.translateX;
        if (Number.isFinite(step?.translateY)) dy -= step.translateY;
      }
      const parent = parents.get(tag);
      if (!parent) return null;
      tag = parent.tag;
      const scroll = scrolls.get(tag);
      if (scroll) {
        dx += scroll.offset[0];
        dy += scroll.offset[1];
      }
    }
    return [x - left + dx, y - top + dy, width, height];
  }

  function updateScroll(entries) {
    const events = [];
    const next = new Map();
    for (const [tag, offset, size] of entries) {
      const node = nodes.get(tag);
      if (!node) continue;
      next.set(tag, {offset, size});
      const [x, y] = offset;
      const [oldX, oldY] = scrolls.get(tag)?.offset ?? [0, 0];
      if (oldX === x && oldY === y) continue;
      for (const [value, axis] of animatedScroll.get(tag) ?? []) {
        if (offset[axis] !== (axis ? oldY : oldX)) events.push([value, 'animatedScroll', offset[axis]]);
      }
      if (!node.props.onScroll) continue;
      const [, , width, height] = rect(tag);
      events.push([node.handle, 'topScroll', {target: tag, contentOffset: {x, y},
        contentInset: {top: 0, left: 0, right: 0, bottom: 0},
        contentSize: {width: size[0], height: size[1]}, layoutMeasurement: {width, height},
        zoomScale: 1, timestamp: performance.now()}]);
    }
    scrolls = next;
    return events;
  }

  function scroll(entries) {
    entries = entries.filter(([tag]) => presented(tag));
    function move(node, dx, dy) {
      const box = boxes.get(node.tag);
      if (box) {
        box[0] -= dx;
        box[1] -= dy;
      }
      const delta = changes.get(node.tag);
      for (const child of node.children) move(child, dx + (delta?.[0] ?? 0), dy + (delta?.[1] ?? 0));
    }
    const changes = new Map();
    for (const [tag, [x, y]] of entries) {
      const [oldX, oldY] = scrolls.get(tag)?.offset ?? [0, 0];
      changes.set(tag, [x - oldX, y - oldY]);
    }
    move(root, 0, 0);
    observers?.layout(true);
    access?.update();
    for (const event of updateScroll(entries)) publish(...event);
    updateVisibility();
  }

  function publish(handle, name, value) {
    if (name === 'animatedScroll') handle.setValue(value);
    else dispatch(handle, name, value);
  }

  function imageEvents([tag, width, height]) {
    const node = nodes.get(tag);
    if (!presented(tag) || node?.name !== 'RCTImageView') return [];
    const key = displayed.get(tag).source;
    if (key !== JSON.stringify(node.props.source) || (sources.has(tag) && sources.get(tag) === key)) return [];
    sources.set(tag, key);
    const uri = node.props.source?.[0]?.uri;
    return [
      [node.handle, 'topLoadStart', {target: tag}],
      width && height ? [node.handle, 'topLoad', {target: tag, source: {uri, width, height}}]
        : [node.handle, 'topError', {target: tag, error: 'Unsupported or invalid image'}],
      [node.handle, 'topLoadEnd', {target: tag}],
    ];
  }

  function imageReady(image) {
    for (const event of imageEvents(image)) publish(...event);
  }

  function layout(entries, images = [], positions = [], frame = capture(), pending = false) {
    for (const [tag, key] of sources) {
      if (frame.get(tag)?.handle !== displayed.get(tag)?.handle || frame.get(tag)?.source !== key || !frame.has(tag)) sources.delete(tag);
    }
    displayed = frame;
    boxes = new Map(entries.filter(([tag]) => presented(tag)).map(([tag, ...box]) => [tag, box]));
    measuring = pending;
    if (!pending) {
      observers?.layout();
      access?.update();
    }
    const events = updateScroll(positions.filter(([tag]) => presented(tag)));
    for (const [tag, request] of commands) {
      if (pending && !presented(tag) && nodes.has(tag)) continue;
      commands.delete(tag);
      if (presented(tag) && nodes.get(tag)?.handle === request.handle) command(tag, request.offset, request.animated);
    }
    for (const request of inputQueue.splice(0)) {
      const {node, name, args} = request;
      if (nodes.get(node.tag)?.handle !== node.handle) continue;
      if (presented(node.tag)) inputCommand(node.tag, name, args);
      else if (pending) inputQueue.push(request);
    }
    const next = new Map();
    for (const [tag] of boxes) {
      const node = nodes.get(tag);
      const provider = node?.name === 'RNCSafeAreaProvider';
      if (!node?.props.onLayout && !provider) continue;
      const box = relative(tag);
      const insets = provider && providerInsets(tag);
      const prior = previous.get(tag);
      const same = prior?.handle === node.handle && box.every((value, i) => prior.box[i] === value);
      next.set(tag, {box, insets, handle: node.handle});
      if (same && (!provider || edges.every(edge => prior.insets?.[edge] === insets[edge]))) continue;
      const [x, y, width, height] = box;
      const frame = {x, y, width, height};
      if (!same && node.props.onLayout) events.push([node.handle, 'topLayout', {target: tag, layout: frame}]);
      if (provider) {
        events.push([node.handle, 'topInsetsChange', {target: tag, frame, insets,
          verticalCornerAdaptedInsets: insets, horizontalCornerAdaptedInsets: insets}]);
      }
    }
    previous = next;
    for (const image of images) events.push(...imageEvents(image));
    for (const request of measurements.splice(0)) {
      if (pending && request.targets.some(node => current(node) && !presented(node.tag))) measurements.push(request);
      else request.callback();
    }
    for (const event of events) publish(...event);
    updateVisibility();
  }

  function click(tag, frame = displayed) {
    const node = nodes.get(tag);
    if (node?.props?.onClick && presented(tag, frame) && frame.get(tag).click) dispatch(node.handle, 'topClick', {target: tag});
  }

  function current(node) {
    const live = nodes.get(node?.tag);
    return live?.handle === node?.handle ? live : undefined;
  }

  function branch(node) {
    const path = [];
    for (let next = current(node); next; next = parents.get(next.tag)) path.push(next);
    return path.reverse();
  }

  const dom = {
    linkRootNode(tag, handle) {
      root = {tag, handle, children: []};
      return root;
    },
    compareDocumentPosition(a, b) {
      if (a === b) return 0;
      const left = branch(a), right = branch(b);
      if (!left.length || !right.length || left[0] !== right[0]) return 1;
      let i = 0;
      while (i < left.length && left[i] === right[i]) i++;
      if (i === left.length) return i === right.length ? 0 : 20;
      if (i === right.length) return 10;
      const siblings = left[i - 1].children;
      return siblings.indexOf(left[i]) < siblings.indexOf(right[i]) ? 4 : 2;
    },
    getElementById(tag, id) {
      if (!id || tag !== root?.tag) return null;
      for (const node of nodes.values()) if (node.props?.nativeID === id) return node.handle;
      return null;
    },
    getTextContent(node) {
      function text(child) {
        if (child.name === 'RCTRawText') return child.props.text ?? '';
        return child.children.map(text).join('');
      }
      const live = current(node);
      return live ? text(live) : '';
    },
    getBorderWidth(node) {
      const props = current(node)?.props;
      if (!props || !boxes.has(node.tag)) return [0, 0, 0, 0];
      return ['Top', 'Right', 'Bottom', 'Left'].map(side => {
        const width = props[`border${side}Width`] ?? props.borderWidth;
        return Number.isFinite(width) ? Math.max(0, Math.round(width)) : 0;
      });
    },
    hasPointerCapture: (node, id) => id === 1 && !!captured && captured.handle === node?.handle && !!current(node),
    setPointerCapture(node, id) {
      if (id === 1 && contact && current(node)) capturePointer(current(node));
    },
    releasePointerCapture(node, id) {
      if (dom.hasPointerCapture(node, id)) capturePointer(undefined);
    },
    getParentNode: node => current(node) ? parents.get(node.tag)?.handle ?? null : null,
    getChildNodes: node => current(node)?.children.map(child => child.handle) ?? [],
    getTagName: node => node.name ?? 'Root',
    isConnected: node => !!current(node),
    getBoundingClientRect: (node, transform = true) => transform
      ? rect(node.tag).slice() : relative(node.tag, root?.tag) ?? [0, 0, 0, 0],
    getScrollPosition: node => scrolls.get(node.tag)?.offset.slice() ?? [0, 0],
    getScrollSize: node => scrolls.get(node.tag)?.size.slice() ?? rect(node.tag).slice(2),
    getInnerSize: node => rect(node.tag).slice(2),
    getOffset(node) {
      const [left, top] = relative(node.tag);
      return [dom.getParentNode(node), top, left];
    },
    measure(node, callback) {
      measure([node], () => {
        const [x, y] = rect(node.tag);
        callback(...relative(node.tag), x, y);
      });
    },
    measureInWindow: (node, callback) => measure([node], () => callback(...rect(node.tag))),
    measureLayout(node, ancestor, fail, success) {
      measure([node, ancestor], () => {
        const box = boxes.has(node.tag) && boxes.has(ancestor.tag) && relative(node.tag, ancestor.tag);
        if (box) success(...box);
        else fail();
      });
    },
    setNativeProps(node, props) {
      const live = current(node);
      if (live) {
        live.props = {...live.props, ...props};
        redraw();
      }
    },
  };

  const manager = {
    createNode: (tag, name, surface, props, handle) => ({tag, name, props: props ?? {}, handle, children: []}),
    cloneNodeWithNewChildren: node => ({...node, children: []}),
    cloneNodeWithNewProps: (node, props) => ({...node, props: {...node.props, ...props}}),
    cloneNodeWithNewChildrenAndProps: (node, props) => ({...node, props: {...node.props, ...props}, children: []}),
    createChildSet: () => [],
    appendChild: (node, child) => node.children.push(child),
    appendChildToSet: (children, child) => children.push(child),
    registerEventHandler(handler) { dispatch = handler; },
    completeRoot(tag, children) {
      if (tag !== root?.tag) throw new Error('Unknown React Native surface');
      root.children = children;
      redraw();
    },
    dispatchCommand(node, name, args) {
      if (isInput(node) && inputCommand && ['focus', 'blur', 'setTextAndSelection'].includes(name)) {
        if (measuring) inputQueue.push({node, name, args});
        else if (nodes.get(node.tag)?.handle === node.handle) inputCommand(node.tag, name, args);
        return;
      }
      if (node.name !== 'RCTScrollView' || !command || !['scrollTo', 'scrollToEnd'].includes(name)) return;
      const offset = name === 'scrollTo' ? [args[0], args[1]] : null;
      if (offset && !offset.every(Number.isFinite)) return;
      const animated = args[offset ? 2 : 0] === true;
      if (measuring) commands.set(node.tag, {handle: node.handle, offset, animated});
      else if (nodes.get(node.tag)?.handle === node.handle) command(node.tag, offset, animated);
    },
    observeVisibility(tag, callback) {
      const state = {callback};
      visibility.set(tag, state);
      if (!measuring) updateVisibility();
      return () => { if (visibility.get(tag) === state) visibility.delete(tag); };
    },
    attachScrollValue(tag, value, axis = 1) {
      const bindings = animatedScroll.get(tag) ?? new Map();
      bindings.set(value, axis);
      animatedScroll.set(tag, bindings);
      const offset = scrolls.get(tag)?.offset[axis];
      if (offset) value.setValue(offset);
      return {detach() {
        bindings.delete(value);
        if (!bindings.size && animatedScroll.get(tag) === bindings) animatedScroll.delete(tag);
      }};
    },
    findShadowNodeByTag_DEPRECATED: tag => nodes.get(tag) ?? null,
    measure: dom.measure,
    measureInWindow: dom.measureInWindow,
    measureLayout: dom.measureLayout,
    setNativeProps: dom.setNativeProps,
    getBoundingClientRect: dom.getBoundingClientRect,
  };
  if (access) {
    manager.sendAccessibilityEvent = (node, action) => { if (current(node)) access.notify(node, action); };
    access.attach({root: () => root, ready: () => !measuring, click, presented, current, input: isInput,
      command: manager.dispatchCommand, box: tag => boxes.get(tag), find: tag => nodes.get(tag)});
  }
  const components = new Set(['RCTView', 'RCTText', 'RCTRawText', 'RCTVirtualText', 'RCTImageView', 'RCTScrollView',
    'RCTScrollContentView', 'RCTSinglelineTextInputView', 'RCTMultilineTextInputView', 'RNCSafeAreaProvider', 'RNCSafeAreaView', 'SafeAreaView']);
  const viewConfig = name => components.has(name) ? {Manager: name, NativeProps: {}} : null;
  const globals = {
    __nativeComponentRegistry__hasComponent: name => components.has(name),
    RN$LegacyInterop_UIManager_getConstants: () => Object.fromEntries([...components].map(name => [name, viewConfig(name)])),
    RN$LegacyInterop_UIManager_getConstantsForViewManager: viewConfig,
    RN$LegacyInterop_UIManager_getDefaultEventTypes: () => ({
      directEventTypes: {topLayout: {registrationName: 'onLayout'}, topScroll: {registrationName: 'onScroll'}},
      bubblingEventTypes: {topClick: {phasedRegistrationNames: {bubbled: 'onClick', captured: 'onClickCapture'}}},
    }),
  };
  return {manager, globals, dom, capture, layout, imageReady, scroll, click, pointer, input, redraw, observe, safeArea};
}
