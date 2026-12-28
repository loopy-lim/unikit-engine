(() => {
  const tasks = [];
  const parents = new Map();
  const factories = new Map();
  let dispatch, root, button;
  globalThis.setTimeout = () => { throw new Error('Timers are not available in this probe'); };
  globalThis.clearTimeout = globalThis.setTimeout;
  globalThis.RN$Bridgeless = true;
  globalThis.RN$registerCallableModule = (name, factory) => factories.set(name, factory);
  globalThis.nativeModuleProxy = {
    NativePerformanceCxx: {now: () => Date.now()},
    NativeMicrotasksCxx: {queueMicrotask: task => tasks.push(task)},
    NativeReactNativeFeatureFlagsCxx: {},
    NativeDOMCxx: {
      linkRootNode: (tag, handle) => (root = {tag, handle}),
      getParentNode: node => parents.get(node.tag) ?? null,
    },
    PlatformConstants: {getConstants: () => ({interfaceIdiom: 'mac', reactNativeVersion: {major: 0, minor: 89, patch: 1}})},
    ExceptionsManager: {reportException: error => { throw new Error(error.message); }},
  };

  function commit(tag, children) {
    if (tag !== root.tag) throw new Error('Unknown surface');
    parents.clear();
    button = null;
    if (!children.length) return mount(null);
    let parent = root, padding = 0;
    while (children.length === 1) {
      const node = children[0];
      parents.set(node.tag, parent.handle);
      if (node.name === 'RCTText' && node.props.onClick && node.children.every(c => c.name === 'RCTRawText')) {
        button = node;
        return mount(node.children.map(c => c.props.text).join(''), padding);
      }
      if (node.name !== 'RCTView') break;
      padding += node.props?.padding ?? 0;
      parent = node;
      children = node.children;
    }
    throw new Error('Expected a single pressable Text inside View');
  }

  globalThis.nativeFabricUIManager = {
    createNode: (tag, name, surface, props, handle) => ({tag, name, props, handle, children: []}),
    cloneNodeWithNewChildren: node => ({...node, children: []}),
    cloneNodeWithNewProps: (node, props) => ({...node, props: {...node.props, ...props}}),
    cloneNodeWithNewChildrenAndProps: (node, props) => ({...node, props: {...node.props, ...props}, children: []}),
    appendChild: (node, child) => node.children.push(child),
    createChildSet: () => [],
    appendChildToSet: (children, child) => children.push(child),
    registerEventHandler: handler => { dispatch = handler; },
    completeRoot: commit,
  };

  function flush() {
    for (let i = 0; tasks.length; i++) {
      if (i === 1000) throw new Error('React did not settle');
      tasks.shift()();
    }
  }
  globalThis.startCounter = () => {
    RN$AppRegistry.runApplication('Counter', {rootTag: 1, initialProps: {}}, 1);
    flush();
  };
  globalThis.pressCounter = () => {
    dispatch(button.handle, 'topClick', {target: button.tag});
    flush();
  };
  globalThis.stopCounter = () => {
    RN$stopSurface(1);
    flush();
    factories.clear();
    root = dispatch = null;
  };
})();
