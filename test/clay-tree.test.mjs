import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {clayTree} from '../src/clay-tree.mjs';
import {createFabric} from '../src/rust-fabric.mjs';

test('retained inactive RN Screens do not cover an earlier tab after navigation back', () => {
  const tabs = [2, 0].map((activityState, i) => ({tag: 2 + 2 * i, name: 'RNSScreen', props: {activityState}}));
  const [active, inactive] = clayTree(tabs);
  assert.doesNotMatch(active.style, /visibility:hidden/);
  assert.match(inactive.style, /visibility:hidden/);
  assert.match(inactive.style, /pointer-events:none/);
  tabs[1].props.activityState = 1;
  assert.doesNotMatch(clayTree(tabs)[1].style, /visibility:hidden/);
});

test('SVG maps Fabric brushes, inherits group paint and excludes external resources', () => {
  const path = {tag: 6, name: 'RNSVGPath', props: {d: 'M0 0L10 10Z', fill: {type: 0, payload: 0xff000000}}};
  const group = {tag: 4, name: 'RNSVGGroup', props: {propList: ['fill'], fill: {type: 0, payload: -65536}}, children: [path]};
  const root = {tag: 2, name: 'RNSVGSvgView', props: {width: 40, height: 40, vbWidth: 10, vbHeight: 10}, children: [group]};
  const [svg] = clayTree([root]);
  assert.equal(svg.kind, 'svg');
  assert.deepEqual(svg.children, []);
  assert.match(svg.attrs.content, /viewBox="0 0 10 10"><g fill="#ff0000"><path d="M0 0L10 10Z">/);
  assert.throws(() => clayTree([root, path]), /duplicate/i);
  path.props.d = 'M0 0"/><image href="https://invalid.test/x';
  assert.throws(() => clayTree([root]), /Invalid SVG path/);
  path.name = 'RNSVGImage';
  assert.doesNotMatch(clayTree([root])[0].attrs.content, /image|https:/);
  group.children = [{tag: 6, name: 'RNSVGDefs', children: [{tag: 8, name: 'RNSVGLinearGradient',
    props: {name: 'paint', gradient: [0, -65536, 1, -16776961]}}]}, {tag: 10, name: 'RNSVGCircle',
    props: {r: 5, fill: {type: 1, brushRef: 'paint'}, propList: ['fill']}}];
  const content = clayTree([root])[0].attrs.content;
  assert.match(content, /<linearGradient id="paint".*stop-color="#ff0000".*stop-color="#0000ff"/);
  assert.match(content, /fill="url\(#paint\)"/);
  root.props.width = root.props.height = 4096;
  assert.throws(() => clayTree([root]), /pixel budget/);
});

test('Clay keeps the latest wheel position while a layout query is in flight', () => {
  const script = readFileSync('runtime/rust/clay/src/bridge.lynxml', 'utf8').split('<script thread="main">')[1].split('</script>')[0];
  const events = [], handlers = {}, queries = {};
  runInNewContext(script, {
    lynx: {
      module: () => ({invoke: (_, data) => events.push(JSON.parse(data))}),
      getEngine: () => ({addEventListener: (name, callback) => { handlers[name] = callback; }}),
    },
    __CreatePage: () => ({}), __CreateElement: () => ({}), __GetElementUniqueID: () => 1,
    __SetInlineStyles() {}, __SetAttribute() {}, __AppendElement() {}, __FlushElementTree() {},
    __AddEventListener(_, name, callback) { handlers[name] = callback; },
    __InvokeUIMethod(_, name, args, callback) { queries[name] = callback; },
  });
  const tree = clayTree([{name: 'RCTScrollView', tag: 2, props: {}, children: []}]);
  handlers.__RenderPage({data: [{type: 'commit', revision: 1, tree}]});
  const wheel = scrollTop => handlers.scroll({detail: {scrollTop, scrollHeight: 500}});
  wheel(25);
  wheel(80);
  queries.getScrollInfo({data: {scrollTop: 0, scrollHeight: 500}});
  queries.boundingClientRect({data: {left: 0, top: 0, width: 120, height: 100}});
  assert.deepEqual(events.map(e => e.type), ['layout']);
  assert.deepEqual(events[0].scrolls, [[2, [0, 80], [0, 500]]]);
  wheel(90);
  assert.deepEqual(events[1], {type: 'scroll', revision: 1, scrolls: [[2, [0, 90], [0, 500]]]});
});

function parseDecls(style) {
  const map = new Map();
  if (!style) return map;
  for (const part of style.split(';')) {
    const idx = part.indexOf(':');
    assert.notEqual(idx, -1, `Invalid CSS declaration: ${part}`);
    const key = part.slice(0, idx);
    const val = part.slice(idx + 1);
    assert.ok(key && val, `Empty CSS key or value in: ${part}`);
    map.set(key, val);
  }
  return map;
}

function collectNodes(nodes, out = []) {
  for (const node of nodes) {
    out.push(node);
    collectNodes(node.children, out);
  }
  return out;
}

test('maps a Fabric snapshot preserving hierarchy, tags, defaults, colors, click, and safe image attrs', () => {
  const raw = JSON.parse(readFileSync(new URL('./clay/fabric.json', import.meta.url), 'utf8'));
  const before = JSON.stringify(raw);
  const mapped = clayTree(raw);
  assert.equal(JSON.stringify(raw), before, 'input tree must not be mutated');

  const inputNodes = collectNodes(raw);
  const outputNodes = collectNodes(mapped);
  assert.deepEqual(outputNodes.map(n => n.tag), inputNodes.map(n => n.tag));

  const byTag = new Map(outputNodes.map(n => [n.tag, n]));
  const allowedKinds = new Set(['view', 'text', 'raw-text', 'scroll-view', 'image', 'input', 'textarea']);
  for (const node of outputNodes) {
    assert.ok(allowedKinds.has(node.kind), `Unexpected kind: ${node.kind}`);
    assert.equal(typeof node.style, 'string');
    assert.equal(typeof node.attrs, 'object');
    assert.equal(typeof node.click, 'boolean');
    assert.ok(Array.isArray(node.children));
  }

  const root = byTag.get(42);
  assert.equal(root.kind, 'view');
  assert.equal(root.click, false);
  const rootStyle = parseDecls(root.style);
  assert.equal(rootStyle.get('display'), 'flex');
  assert.equal(rootStyle.get('flex-direction'), 'column');
  assert.equal(rootStyle.get('flex-grow'), '1');
  assert.equal(rootStyle.get('flex-shrink'), '1');
  assert.equal(rootStyle.get('flex-basis'), '0px');
  assert.equal(rootStyle.get('box-sizing'), 'border-box');
  assert.equal(rootStyle.has('pointer-events'), false, 'box-none must not become pointer-events:none');

  const panel = byTag.get(40);
  const panelStyle = parseDecls(panel.style);
  assert.equal(panelStyle.get('padding'), '20px');
  assert.equal(panelStyle.get('background-color'), '#eef0ff');

  const label = byTag.get(6);
  assert.equal(label.kind, 'text');
  assert.deepEqual(label.children.map(c => [c.tag, c.kind, c.attrs, c.style]), [
    [2, 'raw-text', {text: 'Width: '}, ''],
    [4, 'raw-text', {text: '800'}, ''],
  ]);

  const img = byTag.get(8);
  assert.equal(img.kind, 'image');
  assert.deepEqual(img.attrs, {mode: 'aspectFill'});
  assert.equal('src' in img.attrs, false);
  const imgStyle = parseDecls(img.style);
  assert.equal(imgStyle.get('width'), '10px');
  assert.equal(imgStyle.get('height'), '10px');
  assert.equal(imgStyle.get('overflow'), 'hidden');

  const button = byTag.get(16);
  assert.equal(button.kind, 'view');
  assert.equal(button.click, true);
  assert.equal(parseDecls(button.style).get('background-color'), '#005599');
  assert.equal(parseDecls(byTag.get(14).style).get('color'), '#ffffff');
  assert.deepEqual(byTag.get(10).attrs, {text: '서울 '});

  const toggle = byTag.get(20);
  assert.equal(toggle.click, true);
  const toggleStyle = parseDecls(toggle.style);
  assert.equal(toggleStyle.get('border-radius'), '16px');
  assert.equal(toggleStyle.get('justify-content'), 'center');
  assert.equal(toggleStyle.get('align-items'), 'flex-start');
  assert.equal(toggleStyle.get('background-color'), '#aeaeb2');
  assert.equal(parseDecls(byTag.get(18).style).get('pointer-events'), 'none');

  const scroll = byTag.get(38);
  assert.equal(scroll.kind, 'scroll-view');
  assert.deepEqual(scroll.attrs, {'scroll-y': true, 'scroll-orientation': 'vertical', 'scroll-event-throttle': 1});
  const scrollStyle = parseDecls(scroll.style);
  assert.equal(scrollStyle.get('flex-grow'), '0');
  assert.equal(scrollStyle.get('flex-shrink'), '1');
  assert.equal(scrollStyle.get('height'), '60px');
  assert.equal(scrollStyle.get('width'), '120px');

  const scrollContent = byTag.get(36);
  assert.equal(scrollContent.kind, 'view');
  assert.equal(parseDecls(scrollContent.style).get('flex-shrink'), '0');
  assert.deepEqual(scrollContent.children.map(c => [c.tag, c.click]), [
    [28, true],
    [30, false],
    [32, true],
    [34, true],
  ]);
});

test('integrates directly with createFabric commit snapshots', () => {
  let committed;
  const {manager, dom} = createFabric(tree => { committed = clayTree(tree); });
  dom.linkRootNode(1, 'root');
  const root = manager.createNode(2, 'RCTView', 1, {flex: 1}, 'v');
  const text = manager.createNode(4, 'RCTText', 1, {fontSize: 18, onClick: true}, 't');
  const raw = manager.createNode(6, 'RCTRawText', 1, {text: 'Hello'}, 'r');
  manager.appendChild(text, raw);
  manager.appendChild(root, text);
  manager.completeRoot(1, [root]);

  assert.equal(committed.length, 1);
  assert.equal(committed[0].tag, 2);
  assert.equal(committed[0].children[0].tag, 4);
  assert.equal(committed[0].children[0].click, true);
  assert.equal(parseDecls(committed[0].children[0].style).get('font-size'), '18px');
  assert.deepEqual(committed[0].children[0].children[0], {
    tag: 6, kind: 'raw-text', style: '', attrs: {text: 'Hello'}, click: false, children: [],
  });
});

test('preserves nested RCTVirtualText spans without injecting flex box defaults', () => {
  const [tree] = clayTree([{
    tag: 4,
    name: 'RCTText',
    props: {onClick: true, fontSize: 20, numberOfLines: 2, ellipsizeMode: 'tail', selectable: true},
    children: [
      {tag: 6, name: 'RCTRawText', props: {text: 'Result: '}, children: []},
      {
        tag: 8,
        name: 'RCTVirtualText',
        props: {
          onClick: true,
          color: -65536,
          fontWeight: 'semibold',
          fontStyle: 'italic',
          textDecorationLine: 'underline',
          textDecorationStyle: 'dashed',
          textDecorationColor: 0xff0000ff,
          numberOfLines: 1,
        },
        children: [{tag: 10, name: 'RCTRawText', props: {text: '28'}, children: []}],
      },
    ],
  }]);

  assert.equal(tree.kind, 'text');
  assert.equal(tree.click, true);
  assert.deepEqual(tree.attrs, {'text-maxline': '2', 'text-selection': true});
  const outer = parseDecls(tree.style);
  assert.equal(outer.get('font-size'), '20px');
  assert.equal(outer.get('text-overflow'), 'ellipsis');
  assert.equal(outer.get('flex-shrink'), '0');

  const span = tree.children[1];
  assert.equal(span.tag, 8);
  assert.equal(span.kind, 'text');
  assert.equal(span.click, true);
  assert.deepEqual(span.attrs, {});
  const inner = parseDecls(span.style);
  assert.equal(inner.has('display'), false);
  assert.equal(inner.has('flex-direction'), false);
  assert.equal(inner.has('flex-shrink'), false);
  assert.equal(inner.has('box-sizing'), false);
  assert.equal(inner.get('color'), '#ff0000');
  assert.equal(inner.get('font-weight'), '600');
  assert.equal(inner.get('font-style'), 'italic');
  assert.equal(inner.get('text-decoration'), 'underline dashed #0000ff');
  assert.deepEqual(span.children, [
    {tag: 10, kind: 'raw-text', style: '', attrs: {text: '28'}, click: false, children: []},
  ]);
});

test('image nodes map resizeMode to Clay mode and NEVER include src or extra attrs', () => {
  const cases = [
    ['cover', 'aspectFill'],
    ['contain', 'aspectFit'],
    ['stretch', 'scaleToFill'],
    ['center', 'center'],
    ['repeat', 'scaleToFill'],
    [undefined, 'aspectFill'],
    ['unknown-mode', 'aspectFill'],
  ];
  for (const [resizeMode, expected] of cases) {
    const [node] = clayTree([{
      tag: 2,
      name: 'RCTImageView',
      props: {
        resizeMode,
        src: 'https://evil.example/img.png',
        source: [{uri: 'file:///assets/sample.png'}],
        defaultSource: {uri: 'data:image/png;base64,AAAA'},
        placeholder: 'https://evil.example/ph.png',
        accessibilityLabel: 'hero',
        width: 48,
        height: 48,
      },
      children: [],
    }]);
    assert.equal(node.kind, 'image');
    assert.deepEqual(node.attrs, {mode: expected});
    assert.deepEqual(Object.keys(node.attrs), ['mode']);
  }
});

test('handles RN packed colors (signed/unsigned/alpha) and CSS color strings', () => {
  const [node] = clayTree([{
    tag: 2,
    name: 'RCTView',
    props: {
      backgroundColor: 0x80ff0080,
      borderWidth: 2,
      borderTopColor: -65536,
      borderRightColor: 0,
      borderBottomColor: '#0f8c',
      borderLeftColor: 'rgba(10, 20, 30, 50%)',
      outlineColor: 'hsl(120, 50%, 25%)',
    },
    children: [],
  }]);
  const s = parseDecls(node.style);
  assert.equal(s.get('background-color'), 'rgba(255,0,128,0.502)');
  assert.equal(s.get('border-top-color'), '#ff0000');
  assert.equal(s.get('border-right-color'), 'rgba(0,0,0,0)');
  assert.equal(s.get('border-bottom-color'), 'rgba(0,255,136,0.8)');
  assert.equal(s.get('border-left-color'), 'rgba(10,20,30,0.5)');
  assert.equal(s.get('outline-color'), 'hsl(120,50%,25%)');

  const [bad] = clayTree([{
    tag: 4,
    name: 'RCTView',
    props: {
      backgroundColor: 1e12,
      borderTopColor: 12.5,
      borderRightColor: 'hsl(120, 50, 50)',
      borderBottomColor: 'notacolor',
    },
    children: [],
  }]);
  const bs = parseDecls(bad.style);
  assert.equal(bs.has('background-color'), false);
  assert.equal(bs.has('border-top-color'), false);
  assert.equal(bs.has('border-right-color'), false);
  assert.equal(bs.has('border-bottom-color'), false);
});

test('resolves shorthand spacing, logical edges, negative clamping, and borders', () => {
  const [node] = clayTree([{
    tag: 2,
    name: 'RCTView',
    props: {
      padding: 10,
      paddingHorizontal: 16,
      paddingTop: -20,
      paddingStart: 24,
      margin: 4,
      marginVertical: -8,
      marginRight: 'auto',
      marginEnd: 12,
      gap: 8,
      columnGap: 16,
      borderWidth: 1,
      borderLeftWidth: 3,
      borderRadius: 12,
      borderTopLeftRadius: 0,
      borderTopEndRadius: 6,
    },
    children: [],
  }]);
  const s = parseDecls(node.style);
  assert.equal(s.get('padding-top'), '0px');
  assert.equal(s.get('padding-right'), '16px');
  assert.equal(s.get('padding-bottom'), '10px');
  assert.equal(s.get('padding-left'), '16px');
  assert.equal(s.get('padding-inline-start'), '24px');

  assert.equal(s.get('margin-top'), '-8px');
  assert.equal(s.get('margin-right'), 'auto');
  assert.equal(s.get('margin-bottom'), '-8px');
  assert.equal(s.get('margin-left'), '4px');
  assert.equal(s.get('margin-inline-end'), '12px');

  assert.equal(s.get('row-gap'), '8px');
  assert.equal(s.get('column-gap'), '16px');

  assert.equal(s.get('border-top-width'), '1px');
  assert.equal(s.get('border-left-width'), '3px');
  assert.equal(s.get('border-style'), 'solid');
  assert.equal(s.get('border-top-left-radius'), '0px');
  assert.equal(s.get('border-top-right-radius'), '12px');
  assert.equal(s.get('border-start-end-radius'), '6px');
});

test('supports absolute flexbox, RN flex shorthand semantics, and display:none', () => {
  const nodes = clayTree([
    {
      tag: 2,
      name: 'RCTView',
      props: {
        position: 'absolute',
        inset: 4,
        top: 10,
        right: '5%',
        zIndex: 9,
        aspectRatio: '16/9',
        flex: -2,
        flexWrap: 'wrap',
        alignContent: 'space-evenly',
        alignSelf: 'center',
      },
      children: [],
    },
    {
      tag: 4,
      name: 'RCTView',
      props: {flex: 1, flexShrink: 0, flexBasis: '50%', display: 'none'},
      children: [],
    },
    {
      tag: 6,
      name: 'RCTView',
      props: {flex: 0},
      children: [],
    },
  ]);

  const s0 = parseDecls(nodes[0].style);
  assert.equal(s0.get('position'), 'absolute');
  assert.equal(s0.get('top'), '10px');
  assert.equal(s0.get('right'), '5%');
  assert.equal(s0.get('bottom'), '4px');
  assert.equal(s0.get('left'), '4px');
  assert.equal(s0.get('z-index'), '9');
  assert.equal(s0.get('aspect-ratio'), '1.7778');
  assert.equal(s0.has('flex-grow'), false);
  assert.equal(s0.get('flex-shrink'), '2');
  assert.equal(s0.has('flex-basis'), false);
  assert.equal(s0.get('flex-wrap'), 'wrap');
  assert.equal(s0.has('align-content'), false, 'Lynx align-content does not support space-evenly');
  assert.equal(s0.get('align-self'), 'center');

  const s1 = parseDecls(nodes[1].style);
  assert.equal(s1.get('display'), 'none');
  assert.equal(s1.get('flex-grow'), '1');
  assert.equal(s1.get('flex-shrink'), '0');
  assert.equal(s1.get('flex-basis'), '50%');

  const s2 = parseDecls(nodes[2].style);
  assert.equal(s2.has('flex-grow'), false);
  assert.equal(s2.get('flex-shrink'), '0');
  assert.equal(s2.has('flex-basis'), false);
});

test('maps horizontal scroll-view attrs and propagates row direction to RCTScrollContentView', () => {
  const [scroll] = clayTree([{
    tag: 4,
    name: 'RCTScrollView',
    props: {
      flexDirection: 'row',
      scrollEnabled: false,
      nestedScrollEnabled: true,
      bounces: false,
      showsHorizontalScrollIndicator: false,
      contentOffset: {x: 40, y: 0},
      width: 200,
      height: 50,
    },
    children: [
      {tag: 6, name: 'RCTScrollContentView', props: {}, children: []},
    ],
  }]);

  assert.equal(scroll.kind, 'scroll-view');
  assert.deepEqual(scroll.attrs, {
    'scroll-x': true, 'scroll-orientation': 'horizontal',
    'enable-scroll': false,
    'enable-nested-scroll': true,
    bounces: false,
    'enable-scrollbar': false,
    'initial-scroll-offset': 40,
  });
  assert.equal(parseDecls(scroll.children[0].style).get('flex-direction'), 'row');
});

test('maps input and textarea kinds, attrs, placeholder color, and caret color', () => {
  const nodes = clayTree([
    {
      tag: 2,
      name: 'RCTSinglelineTextInputView',
      props: {
        text: 'secret',
        placeholder: 'Password',
        placeholderTextColor: 0xff8e8e93,
        cursorColor: -16776961,
        secureTextEntry: true,
        maxLength: 32,
        returnKeyType: 'done',
        editable: false,
        autoFocus: true,
        showSoftInputOnFocus: false,
        fontSize: 16,
        lineHeight: 22,
        letterSpacing: 0.5,
        textAlign: 'center',
        fontFamily: 'SF Pro Text, sans-serif',
      },
      children: [],
    },
    {
      tag: 4,
      name: 'RCTMultilineTextInputView',
      props: {
        defaultValue: 'line1\nline2',
        numberOfLines: 4,
        caretHidden: true,
      },
      children: [],
    },
    {
      tag: 6,
      name: 'AndroidTextInput',
      props: {multiline: true, value: 'android multi'},
      children: [],
    },
    {
      tag: 8,
      name: 'AndroidTextInput',
      props: {keyboardType: 'email-address'},
      children: [],
    },
  ]);

  assert.equal(nodes[0].kind, 'input');
  assert.equal(nodes[0].submit, 'blurAndSubmit');
  assert.equal(nodes[1].submit, 'newline');
  assert.deepEqual(nodes[0].attrs, {
    value: 'secret',
    placeholder: 'Password',
    disabled: true,
    maxlength: 32,
    type: 'password',
    'confirm-type': 'done',
    focus: true,
    'show-soft-input-onfocus': false,
  });
  const s0 = parseDecls(nodes[0].style);
  assert.equal(s0.get('-x-placeholder-color'), '#8e8e93');
  assert.equal(s0.get('caret-color'), '#0000ff');
  assert.equal(s0.get('font-size'), '16px');
  assert.equal(s0.get('line-height'), '22px');
  assert.equal(s0.get('letter-spacing'), '0.5px');
  assert.equal(s0.get('text-align'), 'center');
  assert.equal(s0.get('font-family'), "'SF Pro Text',sans-serif");

  assert.equal(nodes[1].kind, 'textarea');
  assert.deepEqual(nodes[1].attrs, {value: 'line1\nline2', maxlines: 4});
  assert.equal(parseDecls(nodes[1].style).get('caret-color'), 'rgba(0,0,0,0)');

  assert.equal(nodes[2].kind, 'textarea');
  assert.deepEqual(nodes[2].attrs, {value: 'android multi'});

  assert.equal(nodes[3].kind, 'input');
  assert.deepEqual(nodes[3].attrs, {type: 'email'});
  assert.equal('value' in nodes[3].attrs, false);
});

test('submit behavior honors explicit overrides without allowing a single-line newline', () => {
  const nodes = clayTree(['submit', 'newline', 'blurAndSubmit', 'submit'].map((submitBehavior, i) => ({
    tag: i + 2, name: 'AndroidTextInput', props: {multiline: i >= 2, submitBehavior}, children: [],
  })));
  assert.deepEqual(nodes.map(node => node.submit), ['submit', 'blurAndSubmit', 'blurAndSubmit', 'submit']);
});

test('maps transforms, perspective, transformOrigin, boxShadow, and textShadow', () => {
  const [box, text] = clayTree([
    {
      tag: 2,
      name: 'RCTView',
      props: {
        transform: [
          {perspective: 800},
          {translate: [4, '10%']},
          {translateX: 12},
          {translateY: '-50%'},
          {scale: 1.25},
          {rotate: '45deg'},
          {skewX: '0.2rad'},
          {matrix: [1, 0, 0, 1, 10, 20]},
        ],
        transformOrigin: ['50%', 10, 99],
        shadowColor: 0xff000000,
        shadowOffset: {width: 0, height: 4},
        shadowOpacity: 0.25,
        shadowRadius: 8,
      },
      children: [],
    },
    {
      tag: 4,
      name: 'RCTText',
      props: {
        boxShadow: [{offsetX: 2, offsetY: 3, blurRadius: 6, spreadDistance: 1, color: '#112233', inset: true}],
        textShadowColor: 0x80000000,
        textShadowOffset: {width: 1, height: 2},
        textShadowRadius: 3,
        fontVariant: ['tabular-nums', 'small-caps', 'stylistic-two', 'stylistic-twenty', 'stylistic-21', 'bad;value'],
        textTransform: 'uppercase',
      },
      children: [{tag: 6, name: 'RCTRawText', props: {text: 'Hi'}, children: []}],
    },
  ]);

  const sb = parseDecls(box.style);
  assert.equal(sb.get('perspective'), '800px');
  assert.equal(
    sb.get('transform'),
    'translate(4px,10%) translateX(12px) translateY(-50%) scale(1.25) rotate(45deg) skewX(0.2rad) matrix(1,0,0,1,10,20)',
  );
  assert.equal(sb.get('transform-origin'), '50% 10px');
  assert.equal(sb.get('box-shadow'), '0px 4px 8px rgba(0,0,0,0.25)');

  const st = parseDecls(text.style);
  assert.equal(st.get('box-shadow'), 'inset 2px 3px 6px 1px #112233');
  assert.equal(st.get('text-shadow'), '1px 2px 3px rgba(0,0,0,0.502)');
  assert.equal(st.get('font-feature-settings'), '"tnum" 1, "smcp" 1, "ss02" 1, "ss20" 1');
  assert.equal(st.get('text-transform'), 'uppercase');
});

test('blocks CSS, script, and URL injection through every style property', () => {
  const [node] = clayTree([{
    tag: 2,
    name: 'RCTText',
    props: {
      backgroundColor: 'url(https://evil.test/bg.png)',
      color: 'red; background-image: url(javascript:alert(1))',
      borderColor: 'expression(alert(1))',
      fontFamily: 'Arial; background: url(http://evil), </style><script>alert(1)</script>, "Inter", url(data:text/html,x)',
      width: '100px; position: fixed',
      height: 'calc(100% - 10px)',
      transform: [
        {translateX: '10px); background: url(https://evil.test)'},
        {rotate: '45deg; alert(1)'},
        {evilOp: 'url(https://evil.test)'},
      ],
      transformOrigin: '0px 0px; background: url(https://evil.test)',
      boxShadow: [{offsetX: '0px; url(https://evil.test)', offsetY: 2, color: 'javascript:alert(1)'}],
      textDecorationColor: 'data:text/css,body{}',
      aspectRatio: '16/9; @import "evil.css"',
      overflow: 'hidden; behavior: url(x.htc)',
      pointerEvents: 'none; } * { color: red',
    },
    children: [],
  }]);

  assert.doesNotMatch(node.style, /url\s*\(|expression\s*\(|javascript:|data:|vbscript:|@import|<script|<\/style>|behavior|evil\.test|alert\(/i);
  const s = parseDecls(node.style);
  assert.equal(s.get('font-family'), 'Inter');
  assert.equal(s.has('background-color'), false);
  assert.equal(s.has('color'), false);
  assert.equal(s.has('border-color'), false);
  assert.equal(s.has('width'), false);
  assert.equal(s.has('height'), false);
  assert.equal(s.has('transform'), false);
  assert.equal(s.has('transform-origin'), false);
  assert.equal(s.has('box-shadow'), false);
  assert.equal(s.has('aspect-ratio'), false);
  assert.equal(s.has('overflow'), false);
  assert.equal(s.has('pointer-events'), false);
});

test('rejects malformed trees and guards against excessive nesting depth', () => {
  assert.deepEqual(clayTree([]), []);
  assert.throws(() => clayTree(null), TypeError);
  assert.throws(() => clayTree({}), TypeError);
  assert.throws(() => clayTree([null]), TypeError);
  assert.throws(() => clayTree([{tag: '2', name: 'RCTView', props: {}, children: []}]), TypeError);

  let deep = [];
  for (let i = 1; i <= 520; i++) {
    deep = [{tag: i, name: 'RCTView', props: {}, children: deep}];
  }
  assert.throws(() => clayTree(deep), RangeError);
});
