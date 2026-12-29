type Node = object;
type Props = {nativeID?: string};
type Fabric = {
  createNode(tag: number, name: string, root: number, props: Props | null, handle: object): Node;
  cloneNodeWithNewProps(node: Node, props: Props): Node;
  cloneNodeWithNewChildren(node: Node): Node;
  cloneNodeWithNewChildrenAndProps(node: Node, props: Props): Node;
  appendChild(parent: Node, child: Node): void;
  appendChildToSet(set: object, child: Node): void;
  attachScrollValue?(tag: number, value: {setValue(n: number): void}): {detach(): void};
};

export const overlayID = 'unikit:root-overlay';
const manager: Fabric = require('unikit:fabric').getFabricUIManager();
const {createNode, cloneNodeWithNewProps, cloneNodeWithNewChildren,
  cloneNodeWithNewChildrenAndProps, appendChild, appendChildToSet} = manager;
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

function clone(previous: Node, next: Node, keepChildren: boolean) {
  if (overlays.has(previous)) overlays.add(next);
  const layers = keepChildren && descendants.get(previous);
  if (layers) descendants.set(next, layers);
  return next;
}

manager.createNode = (tag, name, root, props, handle) => {
  const node = createNode(tag, name, root, props, handle);
  if (props?.nativeID === overlayID) overlays.add(node);
  return node;
};
manager.cloneNodeWithNewProps = (node, props) => clone(node, cloneNodeWithNewProps(node, props), true);
manager.cloneNodeWithNewChildren = node => clone(node, cloneNodeWithNewChildren(node), false);
manager.cloneNodeWithNewChildrenAndProps = (node, props) => clone(node, cloneNodeWithNewChildrenAndProps(node, props), false);
manager.appendChild = (parent, child) => {
  const overlay = overlays.has(child);
  if (!overlay) appendChild(parent, child);
  const nested = descendants.get(child);
  if (!overlay && !nested) return;
  const layers = descendants.get(parent) ?? [];
  if (overlay) layers.push(child);
  if (nested) layers.push(...nested);
  descendants.set(parent, layers);
};
manager.appendChildToSet = (set, child) => {
  appendChildToSet(set, child);
  const layers = descendants.get(child);
  if (layers) for (const layer of layers) appendChildToSet(set, layer);
};
