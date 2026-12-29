import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';

const run = promisify(execFile);
const settings = {
  ReduceMotion: ['org.gnome.desktop.interface', 'enable-animations', 'reduceMotion', 'MinAnimate'],
  VoiceOver: ['org.gnome.desktop.a11y.applications', 'screen-reader-enabled', 'voiceOverOn', 'ScreenReader'],
  DarkerSystemColors: ['org.gnome.desktop.a11y.interface', 'high-contrast', 'increaseContrast', 'HighContrast'],
  Grayscale: [null, null, 'grayscale'],
  InvertColors: [null, null, 'whiteOnBlack'],
  ReduceTransparency: [null, null, 'reduceTransparency'],
};

export async function accessibilitySetting(name, system = process.platform, execute = run) {
  const [schema, key, apple, win] = settings[name];
  const options = {timeout: 2500, windowsHide: true, maxBuffer: 8192};
  if (system === 'linux' && schema) {
    const {stdout} = await execute('/usr/bin/gsettings', ['get', schema, key], options);
    if (/^(true|false)$/.test(stdout.trim())) return (stdout.trim() === 'true') !== (name === 'ReduceMotion');
  } else if (system === 'darwin' && apple) {
    const {stdout} = await execute('/usr/bin/defaults', ['read', 'com.apple.universalaccess', apple], options);
    if (/^[01]$/.test(stdout.trim())) return stdout.trim() === '1';
  } else if (system === 'win32' && win) {
    const shell = join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const script = win === 'MinAnimate' ? "(Get-ItemProperty 'HKCU:\\Control Panel\\Desktop\\WindowMetrics').MinAnimate -eq '0'" :
      `Add-Type -AssemblyName PresentationFramework; [System.Windows.SystemParameters]::${win}`;
    const {stdout} = await execute(shell, ['-NonInteractive', '-NoProfile', '-Command', script], options);
    if (/^(true|false)$/i.test(stdout.trim())) return stdout.trim().toLowerCase() === 'true';
  }
  throw new Error(`No system setting for ${name}`);
}

export function createAccess(send, read = accessibilitySetting) {
  const ids = new WeakMap();
  let next = 1, active = false, published = false, focused, tree, closed = false;
  let actions = new Map();
  const manager = {};
  for (const name of [...Object.keys(settings), 'BoldText']) {
    manager[`getCurrent${name}State`] = success => {
      if (closed) return;
      if (!settings[name]) return success(false);
      read(name).catch(() => false).then(value => { if (!closed) success(value); });
    };
  }
  function announce(text, options) {
    if (!published || closed || typeof text !== 'string' || !text) return;
    send({type: 'announce', text: text.slice(0, 4096), polite: options?.queue === true});
  }
  manager.announceForAccessibility = announce;
  manager.announceForAccessibilityWithOptions = announce;
  manager.setAccessibilityFocus = tag => {
    if (closed) return;
    const node = tree?.find(tag);
    if (node) focus(node);
  };
  function focus(node) {
    focused = node?.handle;
    if (tree?.input(node)) tree.command(node, 'focus', []);
    update();
  }
  function id(node) {
    if (!ids.has(node.handle)) ids.set(node.handle, ++next);
    return ids.get(node.handle);
  }
  function hidden({props: p, name}) {
    return p.accessibilityElementsHidden || p.importantForAccessibility === 'no-hide-descendants' || p.display === 'none' ||
      p.visibility === 'hidden' || p.opacity === 0 || (['RNSScreen', 'RNSModalScreen'].includes(name) && p.activityState === 0);
  }
  function text(node) {
    if (hidden(node) || tree.input(node)) return '';
    if (typeof node.props.accessibilityLabel === 'string') return node.props.accessibilityLabel;
    if (node.name === 'RCTRawText') return node.props.text ?? '';
    return node.children.map(text).filter(Boolean).join(' ');
  }
  function update() {
    if (!active || closed || !tree || !tree.ready()) return;
    const items = [], targets = new Map();
    let focusId = 0;
    function visit(node, parent) {
      const p = node.props;
      if (hidden(node) || !tree.presented(node.tag)) return;
      const input = tree.input(node);
      const label = ['RCTText', 'Text', 'RCTVirtualText'].includes(node.name);
      const clickable = !!p.onClick;
      const role = input ? (p.secureTextEntry ? 'password' : p.multiline ? 'multiline' : 'input') :
        p.accessibilityRole ?? p.role ?? (clickable ? 'button' : label ? 'text' : node.name === 'RCTImageView' ? 'image' : 'group');
      const grouped = p.accessible === true || clickable || label;
      const box = tree.box(node.tag);
      if (box && p.importantForAccessibility !== 'no' && (role !== 'group' || p.accessibilityLabel || grouped)) {
        const key = id(node);
        const name = (p.accessibilityLabel ?? (grouped ? text(node) : p.placeholder)) || '';
        const state = p.accessibilityState ?? {};
        const disabled = !!(state.disabled || p.disabled || (input && p.editable === false));
        const value = p.secureTextEntry ? undefined : p.accessibilityValue?.text ?? (input ? p.text : undefined);
        items.push({id: key, parent, role, name, value, hint: p.accessibilityHint, box, state, disabled, click: clickable && !disabled});
        if (focused === node.handle) focusId = key;
        if (!disabled) targets.set(key, node);
        parent = key;
        if (grouped || input) return;
      }
      for (const child of node.children) visit(child, parent);
    }
    const root = tree.root();
    if (!root) return;
    function visibleModal(node) {
      if (hidden(node) || !tree.presented(node.tag)) return;
      for (let i = node.children.length - 1; i >= 0; i--) {
        const modal = visibleModal(node.children[i]);
        if (modal) return modal;
      }
      if (node.props.accessibilityViewIsModal) return node;
    }
    const modal = root.children.slice().reverse().map(visibleModal).find(Boolean);
    for (const node of modal ? [modal] : root.children) visit(node, 0);
    actions = targets;
    published = true;
    send({type: 'accessTree', items, focus: focusId});
  }
  return {
    manager, update,
    attach(context) { tree = context; },
    event(event) {
      if (event.active !== undefined) {
        active = event.active;
        published = false;
        if (!active) actions.clear();
        update();
        return;
      }
      const node = actions.get(event.id);
      if (!active || !node || !tree.ready() || !tree.current(node) || !tree.presented(node.tag)) return;
      if (event.action === 'click') tree.click(node.tag);
      else if (event.action === 'focus') focus(node);
    },
    notify(node, action) {
      if (action === 'focus') focus(node);
      if (action === 'click') tree.click(node.tag);
    },
    input(node, name) {
      if (name === 'topFocus') focused = node.handle;
      else if (name === 'topBlur' && focused === node.handle) focused = undefined;
      else return;
      update();
    },
    close() { closed = true; actions.clear(); tree = undefined; },
  };
}
