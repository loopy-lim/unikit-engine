import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AppRegistry, Pressable, Text, TurboModuleRegistry, View } from 'react-native';

function pairEvent(kind, counter, success) {
  if (kind === 'b') return { ...counter, b: counter.b + 1 };
  if (kind === 's') return { ...counter, s: counter.s + 1 };
  if (kind === 'e') return { ...counter, ok: counter.ok + (success ? 1 : 0) };
  return { ...counter, fail: counter.fail + (success ? 0 : 1) };
}

function GesturePads({
  onTapEvent,
  onPanEvent,
  onV3Event,
  onLongPressEvent,
  onExclusiveEvent,
  onSiblingEvent,
  onV3LongPress,
  puckX,
  puckY,
  onSingle,
  onDetach,
}) {
  const {Gesture, GestureDetector, useTapGesture, useLongPressGesture} = require('react-native-gesture-handler');
  const tap = useMemo(
    () =>
      Gesture.Tap()
        .runOnJS(true)
        .maxDistance(30)
        .shouldCancelWhenOutside(true)
        .onBegin(() => onTapEvent('b'))
        .onStart(() => onTapEvent('s'))
        .onEnd((e, success) => onTapEvent('e', e, success))
        .onFinalize((e, success) => onTapEvent('f', e, success)),
    [onTapEvent]
  );

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .runOnJS(true)
        .minDistance(8)
        .onBegin(() => onPanEvent('b'))
        .onStart(() => onPanEvent('s'))
        .onUpdate((e) => onPanEvent('u', e))
        .onChange((e) => onPanEvent('c', e))
        .onEnd((e, success) => onPanEvent('e', e, success))
        .onFinalize((e, success) => onPanEvent('f', e, success)),
    [onPanEvent]
  );

  const v3Tap = useTapGesture({
    runOnJS: true,
    disableReanimated: true,
    maxDistance: 30,
    onBegin: useCallback(() => onV3Event('b'), [onV3Event]),
    onActivate: useCallback(() => onV3Event('a'), [onV3Event]),
    onDeactivate: useCallback((e) => onV3Event('d', e), [onV3Event]),
    onFinalize: useCallback((e) => onV3Event('f', e), [onV3Event]),
  });

  const longPress = useMemo(
    () =>
      Gesture.LongPress()
        .runOnJS(true)
        .minDuration(300)
        .maxDistance(12)
        .shouldCancelWhenOutside(true)
        .onBegin(() => onLongPressEvent('b'))
        .onStart((e) => onLongPressEvent('s', e))
        .onTouchesMove(() => onLongPressEvent('m'))
        .onEnd((e, success) => onLongPressEvent('e', e, success))
        .onFinalize((e, success) => onLongPressEvent('f', e, success)),
    [onLongPressEvent]
  );

  const pressOrTap = useMemo(
    () =>
      Gesture.Exclusive(
        Gesture.LongPress()
          .runOnJS(true)
          .minDuration(300)
          .maxDistance(12)
          .onBegin(() => onExclusiveEvent('lp', 'b'))
          .onStart(() => onExclusiveEvent('lp', 's'))
          .onEnd((e, success) => onExclusiveEvent('lp', 'e', success))
          .onFinalize((e, success) => onExclusiveEvent('lp', 'f', success)),
        Gesture.Tap()
          .runOnJS(true)
          .maxDistance(12)
          .onBegin(() => onExclusiveEvent('tap', 'b'))
          .onStart(() => onExclusiveEvent('tap', 's'))
          .onEnd((e, success) => onExclusiveEvent('tap', 'e', success))
          .onFinalize((e, success) => onExclusiveEvent('tap', 'f', success))
      ),
    [onExclusiveEvent]
  );

  const siblingLongPress = useMemo(
    () =>
      Gesture.LongPress()
        .runOnJS(true)
        .minDuration(300)
        .maxDistance(12)
        .onBegin(() => onSiblingEvent('lp', 'b'))
        .onStart(() => onSiblingEvent('lp', 's'))
        .onEnd((e, success) => onSiblingEvent('lp', 'e', success))
        .onFinalize((e, success) => onSiblingEvent('lp', 'f', success)),
    [onSiblingEvent]
  );
  const siblingTap = useMemo(
    () =>
      Gesture.Tap()
        .runOnJS(true)
        .maxDistance(12)
        .onBegin(() => onSiblingEvent('tap', 'b'))
        .onStart(() => onSiblingEvent('tap', 's'))
        .onEnd((e, success) => onSiblingEvent('tap', 'e', success))
        .onFinalize((e, success) => onSiblingEvent('tap', 'f', success)),
    [onSiblingEvent]
  );

  const v3LongPress = useLongPressGesture({
    runOnJS: true,
    disableReanimated: true,
    minDuration: 300,
    maxDistance: 12,
    onBegin: useCallback(() => onV3LongPress('b'), [onV3LongPress]),
    onActivate: useCallback((e) => onV3LongPress('a', e), [onV3LongPress]),
    onDeactivate: useCallback((e) => onV3LongPress('d', e), [onV3LongPress]),
    onFinalize: useCallback((e) => onV3LongPress('f', e), [onV3LongPress]),
  });

  const [child, setChild] = useState(true);
  const [over, setOver] = useState(true);
  const releasePan = useMemo(() => Gesture.Pan().runOnJS(true).minDistance(8)
    .onStart(() => setOver(false)).onFinalize((e, success) => onDetach(success)), [onDetach]);
  const detachPan = useMemo(() => Gesture.Pan().runOnJS(true).minDistance(8)
    .onStart(() => setChild(false)).onFinalize((e, success) => onDetach(success)), [onDetach]);
  const [enabled, setEnabled] = useState(true);
  const exclusive = useMemo(() => Gesture.Exclusive(
    Gesture.Tap().runOnJS(true).numberOfTaps(2).maxDelay(8000).enabled(enabled)
      .onBegin(() => setTimeout(() => setEnabled(false), 400)),
    Gesture.Tap().runOnJS(true).onStart(onSingle),
  ), [enabled, onSingle]);

  const clampedX = Math.max(-70, Math.min(70, puckX));
  const clampedY = Math.max(-35, Math.min(35, puckY));

  return (
    <>
      <GestureDetector gesture={tap}>
        <View
          style={{
            position: 'absolute',
            left: 40,
            top: 150,
            width: 200,
            height: 140,
            borderRadius: 10,
            backgroundColor: '#dbeafe',
            borderWidth: 2,
            borderColor: '#2563eb',
            alignItems: 'center',
            justifyContent: 'center',
          }}>
          <Text style={{ fontSize: 16, fontWeight: '700', color: '#1e3a8a' }}>Tap Pad</Text>
        </View>
      </GestureDetector>

      <GestureDetector gesture={pan}>
        <View
          style={{
            position: 'absolute',
            left: 280,
            top: 150,
            width: 240,
            height: 140,
            borderRadius: 10,
            backgroundColor: '#dcfce7',
            transform: [{scale: 0.75}],
            borderWidth: 2,
            borderColor: '#16a34a',
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'hidden',
          }}>
          <View
            style={{
              width: 36,
              height: 36,
              borderRadius: 18,
              backgroundColor: '#15803d',
              transform: [{ translateX: clampedX }, { translateY: clampedY }],
            }}
          />
          <Text style={{ fontSize: 14, fontWeight: '700', color: '#14532d', marginTop: 6 }}>
            Pan Pad
          </Text>
        </View>
      </GestureDetector>

      <GestureDetector gesture={releasePan}>
        <View style={{position:'absolute', top:520, left:320, width:140, height:52, backgroundColor:'#dcfce7'}}>
          <Text style={{padding:14}}>Release pan</Text>
        </View>
      </GestureDetector>
      {over && <View collapsable={false} style={{position:'absolute', top:520, left:476, width:140, height:52, backgroundColor:'#e2e8f0'}}>
        <Text style={{padding:14}}>Removed target</Text>
      </View>}
      <GestureDetector gesture={detachPan}>
        <View style={{position: 'absolute', top: 420, left: 40, width: 260, height: 64, backgroundColor: '#cce5ff'}}>
          {child && <View collapsable={false} style={{width: 96, height: 64, backgroundColor: '#205588'}} />}
        </View>
      </GestureDetector>
      <GestureDetector gesture={exclusive}>
        <View style={{position: 'absolute', top: 340, left: 420, width: 180, height: 48, backgroundColor: '#bde4f1'}}>
          <Text style={{padding: 12}}>Exclusive tap</Text>
        </View>
      </GestureDetector>
      <View style={{ position: 'absolute', left: 560, top: 150, width: 200, height: 140 }}>
        <GestureDetector gesture={v3Tap}>
          <View
            style={{
              width: 200,
              height: 140,
              borderRadius: 10,
              backgroundColor: '#fef3c7',
              borderWidth: 2,
              borderColor: '#d97706',
              alignItems: 'center',
              justifyContent: 'center',
            }}>
            <Text style={{ fontSize: 16, fontWeight: '700', color: '#78350f' }}>V3 Tap Pad</Text>
          </View>
        </GestureDetector>
      </View>
      <GestureDetector gesture={v3LongPress}>
        <View
          style={{
            position: 'absolute',
            left: 620,
            top: 300,
            width: 160,
            height: 84,
            borderRadius: 10,
            backgroundColor: '#ede9fe',
            borderWidth: 2,
            borderColor: '#7c3aed',
            alignItems: 'center',
            justifyContent: 'center',
          }}>
          <Text style={{ fontSize: 15, fontWeight: '700', color: '#4c1d95' }}>V3 LP Pad</Text>
        </View>
      </GestureDetector>
      <GestureDetector gesture={longPress}>
        <View
          style={{
            position: 'absolute',
            left: 320,
            top: 420,
            width: 140,
            height: 80,
            borderRadius: 10,
            backgroundColor: '#ffe4e6',
            borderWidth: 2,
            borderColor: '#e11d48',
            alignItems: 'center',
            justifyContent: 'center',
          }}>
          <Text style={{ fontSize: 15, fontWeight: '700', color: '#881337' }}>LP Pad</Text>
        </View>
      </GestureDetector>
      <GestureDetector gesture={pressOrTap}>
        <View
          style={{
            position: 'absolute',
            left: 476,
            top: 420,
            width: 140,
            height: 80,
            borderRadius: 10,
            backgroundColor: '#cffafe',
            borderWidth: 2,
            borderColor: '#0891b2',
            alignItems: 'center',
            justifyContent: 'center',
          }}>
          <Text style={{ fontSize: 14, fontWeight: '700', color: '#164e63' }}>Exclusive LP/Tap</Text>
        </View>
      </GestureDetector>
      <GestureDetector gesture={siblingTap}>
        <GestureDetector gesture={siblingLongPress}>
          <View
            style={{
              position: 'absolute',
              left: 632,
              top: 420,
              width: 140,
              height: 80,
              borderRadius: 10,
              backgroundColor: '#fef9c3',
              borderWidth: 2,
              borderColor: '#ca8a04',
              alignItems: 'center',
              justifyContent: 'center',
            }}>
            <Text style={{ fontSize: 14, fontWeight: '700', color: '#713f12' }}>Sibling LP+Tap</Text>
          </View>
        </GestureDetector>
      </GestureDetector>
    </>
  );
}

function App() {
  const {GestureHandlerRootView, TapGestureHandler} = require('react-native-gesture-handler');
  const doubleTap = React.useRef(null);
  const [legacy, setLegacy] = useState('');
  const mark = key => setLegacy(v => v + key);
  const [mounted, setMounted] = useState(true);
  const [gen, setGen] = useState(1);
  const [rejected, setRejected] = useState(0);
  const [detached, setDetached] = useState('');
  const onDetach = useCallback(ok => setDetached(s => s + (ok ? 'E' : 'C')), []);
  const [singles, setSingles] = useState(0);
  const onSingle = useCallback(() => setSingles(n => n + 1), []);
  const emptyPair = { b: 0, s: 0, ok: 0, fail: 0 };
  const [exclusivePress, setExclusivePress] = useState({ lp: emptyPair, tap: { ...emptyPair } });
  const onExclusiveEvent = useCallback(
    (side, kind, success) =>
      setExclusivePress(prev => ({ ...prev, [side]: pairEvent(kind, prev[side], success) })),
    []
  );
  const [siblings, setSiblings] = useState({ lp: emptyPair, tap: { ...emptyPair } });
  const onSiblingEvent = useCallback(
    (side, kind, success) =>
      setSiblings(prev => ({ ...prev, [side]: pairEvent(kind, prev[side], success) })),
    []
  );
  const [lp, setLp] = useState({ b: 0, s: 0, m: 0, e: 0, ok: 0, can: 0, f: 0, fail: 0, dur: 0, sdur: 0, x: 0, y: 0 });
  const [v3lp, setV3lp] = useState({ b: 0, a: 0, d: 0, ok: 0, f: 0, dur: 0 });
  const [tap, setTap] = useState({ b: 0, s: 0, e: 0, ok: 0, f: 0, fail: 0, x: 0, y: 0 });
  const [pan, setPan] = useState({
    b: 0,
    s: 0,
    u: 0,
    c: 0,
    e: 0,
    ok: 0,
    can: 0,
    f: 0,
    tx: 0,
    ty: 0,
  });
  const [v3, setV3] = useState({ b: 0, a: 0, d: 0, ok: 0, f: 0 });

  useEffect(() => {
    const mod = TurboModuleRegistry.getEnforcing('RNGestureHandlerModule');
    let rejectedUnsupported = false;
    try {
      mod.createGestureHandler('PinchGestureHandler', 999999, {});
    } catch {
      rejectedUnsupported = true;
    }
    let guarded = 0;
    const tag = 999998;
    mod.createGestureHandler('TapGestureHandler', tag, {});
    function nestedDrop() {
      try {
        mod.dropGestureHandler(tag);
      } catch (e) {
        if (e.message.includes('Gesture mutation during configuration')) guarded++;
      }
    }
    mod.updateGestureHandlerConfig(tag, { get enabled() { nestedDrop(); return true; } });
    mod.configureRelations(tag, { get waitFor() { nestedDrop(); return []; } });
    try {
      mod.updateGestureHandlerConfig(tag, {mouseButton: 2});
    } catch (e) {
      if (e.message.includes('left mouse button')) guarded++;
    }
    for (const [config, message] of [
      [{minPointers: 2}, 'single-pointer'],
      [{hitSlop: 5}, 'hitSlop'],
      [{dispatchesReanimatedEvents: 1}, 'must be a boolean'],
      [{dispatchesReanimatedEvents: true}, 'require Reanimated'],
      [{manualActivation: true, needsPointerData: true}, 'requires Pan touch Worklets'],
    ]) {
      try {
        mod.updateGestureHandlerConfig(tag, config);
      } catch (e) {
        if (e.message.includes(message)) guarded++;
      }
    }
    mod.dropGestureHandler(tag);
    const uiBindings = mod.installUIRuntimeBindings();
    let rejectedLongPress = 0;
    for (const config of [{ numberOfPointers: 2 }, { maxDurationMs: 300 }]) {
      try {
        mod.createGestureHandler('LongPressGestureHandler', 999997, config);
      } catch {
        rejectedLongPress++;
      }
    }
    mod.createGestureHandler('LongPressGestureHandler', 999997, {
      minDurationMs: 250,
      maxDist: 8,
      numberOfPointers: 1,
    });
    try {
      mod.updateGestureHandlerConfig(999997, { minDurationMs: -1 });
    } catch (e) {
      if (e.message.includes('LongPressGestureHandler')) rejectedLongPress++;
    }
    mod.dropGestureHandler(999997);
    if (guarded === 8 && rejectedUnsupported && uiBindings === false && rejectedLongPress === 3) {
      setRejected(1);
    }
  }, []);

  const onTapEvent = useCallback((kind, event, success) => {
    setTap((prev) => {
      if (kind === 'b') return { ...prev, b: prev.b + 1 };
      if (kind === 's') return { ...prev, s: prev.s + 1 };
      if (kind === 'e') {
        return {
          ...prev,
          e: prev.e + 1,
          ok: prev.ok + (success ? 1 : 0),
          x: Math.round(event.x),
          y: Math.round(event.y),
        };
      }
      return { ...prev, f: prev.f + 1, fail: prev.fail + (success ? 0 : 1) };
    });
  }, []);

  const onPanEvent = useCallback((kind, event, success) => {
    setPan((prev) => {
      if (kind === 'b') return { ...prev, b: prev.b + 1 };
      if (kind === 's') return { ...prev, s: prev.s + 1 };
      if (kind === 'u') {
        return {
          ...prev,
          u: prev.u + 1,
          tx: Math.round(event.translationX),
          ty: Math.round(event.translationY),
        };
      }
      if (kind === 'c') return { ...prev, c: prev.c + 1 };
      if (kind === 'e') {
        return {
          ...prev,
          e: prev.e + 1,
          ok: prev.ok + (success ? 1 : 0),
          can: prev.can + (success ? 0 : 1),
          local: `${Math.round(event.x)},${Math.round(event.y)}`,
          tx: Math.round(event.translationX),
          ty: Math.round(event.translationY),
        };
      }
      return { ...prev, f: prev.f + 1 };
    });
  }, []);

  const onV3Event = useCallback((kind, event) => {
    setV3((prev) => {
      if (kind === 'b') return { ...prev, b: prev.b + 1 };
      if (kind === 'a') return { ...prev, a: prev.a + 1 };
      if (kind === 'd') return { ...prev, d: prev.d + 1, ok: prev.ok + (event.canceled ? 0 : 1) };
      return { ...prev, f: prev.f + 1 };
    });
  }, []);

  const onLongPressEvent = useCallback((kind, event, success) => {
    setLp((prev) => {
      if (kind === 'b') return { ...prev, b: prev.b + 1 };
      if (kind === 'm') return { ...prev, m: prev.m + 1 };
      if (kind === 's') {
        return {
          ...prev,
          s: prev.s + 1,
          sdur: Math.round(event.duration),
          x: Math.round(event.x),
          y: Math.round(event.y),
        };
      }
      if (kind === 'e') {
        return {
          ...prev,
          e: prev.e + 1,
          ok: prev.ok + (success ? 1 : 0),
          can: prev.can + (success ? 0 : 1),
          dur: Math.round(event.duration),
        };
      }
      return { ...prev, f: prev.f + 1, fail: prev.fail + (success ? 0 : 1) };
    });
  }, []);

  const onV3LongPress = useCallback((kind, event) => {
    setV3lp((prev) => {
      if (kind === 'b') return { ...prev, b: prev.b + 1 };
      if (kind === 'a') return { ...prev, a: prev.a + 1, dur: Math.round(event.duration) };
      if (kind === 'd') {
        return { ...prev, d: prev.d + 1, ok: prev.ok + (event.canceled ? 0 : 1), dur: Math.round(event.duration) };
      }
      return { ...prev, f: prev.f + 1 };
    });
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: '#ffffff' }}>
      <Text
        style={{
          position: 'absolute',
          left: 20,
          top: 12,
          fontSize: 22,
          fontWeight: '700',
          color: '#111827',
        }}>
        Gestures
      </Text>

      <Text style={{ position: 'absolute', left: 20, top: 48, width: 760, lineHeight: 22, fontSize: 14, color: '#111827' }}>
        {`A tap=b${tap.b}/s${tap.s}/e${tap.e}/ok${tap.ok}/f${tap.f}/fail${tap.fail} xy=${tap.x},${tap.y} `}
        {`pan=b${pan.b}/s${pan.s}/u${pan.u}/c${pan.c}/e${pan.e}/ok${pan.ok}/can${pan.can}/f${pan.f} tr=${pan.tx},${pan.ty} `}
        {`v3=b${v3.b}/a${v3.a}/d${v3.d}/ok${v3.ok}/f${v3.f} gen=${gen} m=${mounted ? 1 : 0} rej=${rejected} local=${pan.local ?? '-'} single=${singles} detached=${detached} `}
        {`lp=b${lp.b}/s${lp.s}/m${lp.m}/e${lp.e}/ok${lp.ok}/can${lp.can}/f${lp.f}/fail${lp.fail} dur=${lp.dur}/${lp.sdur} xy=${lp.x},${lp.y} `}
        {`ex=l${exclusivePress.lp.b}/${exclusivePress.lp.s}/${exclusivePress.lp.ok}/${exclusivePress.lp.fail}t${exclusivePress.tap.b}/${exclusivePress.tap.s}/${exclusivePress.tap.ok}/${exclusivePress.tap.fail} `}
        {`sib=l${siblings.lp.b}/${siblings.lp.s}/${siblings.lp.ok}/${siblings.lp.fail}t${siblings.tap.b}/${siblings.tap.s}/${siblings.tap.ok}/${siblings.tap.fail} `}
        {`v3lp=b${v3lp.b}/a${v3lp.a}/d${v3lp.d}/ok${v3lp.ok}/f${v3lp.f} dur=${v3lp.dur} legacy=${legacy}`}
      </Text>

      <TapGestureHandler waitFor={doubleTap} onActivated={() => mark('S')}>
        <TapGestureHandler ref={doubleTap} numberOfTaps={2} maxDelayMs={1200}
          onBegan={() => mark('B')} onFailed={() => mark('F')} onActivated={() => mark('D')}>
          <View style={{position:'absolute', top:520, left:40, width:260, height:52, backgroundColor:'#e2e8f0'}}>
            <Text style={{padding:14}}>Legacy single / double tap</Text>
          </View>
        </TapGestureHandler>
      </TapGestureHandler>

      {mounted ? (
        <GesturePads
          key={gen}
          onTapEvent={onTapEvent}
          onPanEvent={onPanEvent}
          onV3Event={onV3Event}
          onSingle={onSingle}
          onDetach={onDetach}
          onLongPressEvent={onLongPressEvent}
          onExclusiveEvent={onExclusiveEvent}
          onSiblingEvent={onSiblingEvent}
          onV3LongPress={onV3LongPress}
          puckX={pan.tx}
          puckY={pan.ty}
        />
      ) : null}

      <Pressable
        onPress={() => setMounted(false)}
        style={{
          position: 'absolute',
          left: 40,
          top: 340,
          width: 160,
          height: 48,
          borderRadius: 8,
          backgroundColor: '#fee2e2',
          borderWidth: 2,
          borderColor: '#dc2626',
          alignItems: 'center',
          justifyContent: 'center',
        }}>
        <Text style={{ fontSize: 15, fontWeight: '700', color: '#991b1b' }}>Unmount</Text>
      </Pressable>

      <Pressable
        onPress={() => {
          setGen((g) => g + 1);
          setMounted(true);
        }}
        style={{
          position: 'absolute',
          left: 220,
          top: 340,
          width: 160,
          height: 48,
          borderRadius: 8,
          backgroundColor: '#e0e7ff',
          borderWidth: 2,
          borderColor: '#4f46e5',
          alignItems: 'center',
          justifyContent: 'center',
        }}>
        <Text style={{ fontSize: 15, fontWeight: '700', color: '#3730a3' }}>Remount</Text>
      </Pressable>
    </GestureHandlerRootView>
  );
}

function Host() {
  const [ready, setReady] = useState(false);
  return <View collapsable={false} style={{flex: 1, marginLeft: 16, backgroundColor: '#e2e8f0'}}>
    {ready ? <App /> : <Pressable style={{flex: 1}} onPress={() => setReady(true)}>
      <Text style={{fontSize: 24}}>Load Gestures</Text>
    </Pressable>}
  </View>;
}

AppRegistry.registerComponent('GesturesFixture', () => Host);
