import React, {useEffect, useState} from 'react';
import {AppRegistry, Text, TurboModuleRegistry, View} from 'react-native';
import {
  Gesture, GestureDetector, GestureHandlerRootView, GestureStateManager, useLongPressGesture, usePanGesture,
} from 'react-native-gesture-handler';
import Animated, {useSharedValue, useAnimatedStyle} from 'react-native-reanimated';
import {createWorkletRuntime, isUIRuntime, runOnRuntimeSync, runOnUISync} from 'react-native-worklets';

const box = (left, top, width, height, backgroundColor) => ({position: 'absolute', left, top, width, height, backgroundColor});

function Pad({gesture, label, style}) {
  return <GestureDetector gesture={gesture}>
    <View style={style}><Text style={{padding: 10, fontSize: 16}}>{label}</Text></View>
  </GestureDetector>;
}

function WorkletPads() {
  const a = useSharedValue(0);
  const b = useSharedValue(0);
  const sx = useSharedValue(0);
  const sy = useSharedValue(0);
  const first = useSharedValue(0);
  const second = useSharedValue(0);
  const terminal = useSharedValue('');
  const taps = useSharedValue(0);
  const holds = useSharedValue(0);
  const pan = Gesture.Pan().minDistance(8).runOnJS(false)
    .onBegin(e => { 'worklet'; if (isUIRuntime() && e.x === 60 && e.y === 50) a.value = 1; })
    .onStart(() => { 'worklet'; if (a.value === 1) a.value = 2; })
    .onUpdate(e => { 'worklet'; if (a.value === 2) sx.value = e.translationX; })
    .onEnd((e, success) => { 'worklet'; if (a.value === 2) a.value = success ? 3 : 4; })
    .onFinalize((e, success) => { 'worklet'; if (a.value === 3 && success) a.value = 5; });
  const modern = usePanGesture({
    minDistance: 8,
    onBegin: e => { 'worklet'; if (isUIRuntime() && e.x === 60 && e.y === 50) b.value = 1; },
    onActivate: () => { 'worklet'; if (b.value === 1) b.value = 2; },
    onUpdate: e => { 'worklet'; if (b.value === 2) sy.value = e.translationY; },
    onDeactivate: e => { 'worklet'; if (b.value === 2) b.value = e.canceled ? 4 : 3; },
    onFinalize: e => { 'worklet'; if (b.value === 3 && !e.canceled) b.value = 5; },
  });
  const manual = Gesture.Pan().manualActivation(true).minDistance(4)
    .onBegin(e => {
      'worklet';
      if (e.x === 30) {
        terminal.value = 'B';
        throw new Error('Synthetic begin failure');
      }
    })
    .onTouchesDown((e, manager) => {
      'worklet';
      if (!isUIRuntime() || e.numberOfTouches !== 1 || e.allTouches[0].id !== e.changedTouches[0].id) return;
      first.value = 1;
      terminal.value = '';
      const x = e.changedTouches[0].x;
      if (x < 25) manager.fail();
      if (x === 120) {
        manager.activate();
        GestureStateManager.activate(e.handlerTag + 1);
      }
      if (x === 140) {
        for (let i = 0; i < 9; ++i) manager.activate();
      }
    })
    .onTouchesMove((e, manager) => {
      'worklet';
      const x = e.changedTouches[0].x;
      if (x === 130) manager.end();
      else if (x >= 80) manager.activate();
    })
    .onStart(e => {
      'worklet';
      if (first.value === 1) first.value = 2;
      if (e.x === 115) throw new Error('Synthetic activation failure');
    })
    .onUpdate(e => {
      'worklet';
      if (e.x === 115) terminal.value += '!';
      if (e.x === 150) throw new Error('Synthetic gesture failure');
    })
    .onTouchesUp((e, manager) => {
      'worklet';
      if (e.numberOfTouches !== 0 || e.allTouches.length !== 1 || e.changedTouches.length !== 1 ||
          e.allTouches[0].id !== e.changedTouches[0].id || e.allTouches[0].x !== e.changedTouches[0].x) return;
      terminal.value += 'U';
      if (e.changedTouches[0].x !== 70) manager.end();
    })
    .onTouchesCancelled(e => {
      'worklet';
      if (e.allTouches.length === 1 && e.changedTouches.length === 1 && e.allTouches[0].id === e.changedTouches[0].id)
        terminal.value += 'C';
    })
    .onEnd((e, success) => { 'worklet'; terminal.value += success ? 'E' : 'F'; })
    .onFinalize((e, success) => {
      'worklet';
      const events = terminal.value;
      if (events === 'B' && !success) {
        first.value = 11;
      } else if (first.value === 1 && events === 'C' && !success) {
        first.value = e.x === 120 ? 5 : e.x === 140 ? 6 : 4;
      } else if (e.numberOfPointers === 1) {
        if (events === 'U' && first.value === 1) first.value = success ? 7 : 8;
        if (events === 'CE' && success) first.value = 9;
        if (events === 'CF' && !success) first.value = 10;
        if (events === 'UE' && success) first.value = 3;
      }
    });
  const manualHook = usePanGesture({
    manualActivation: true,
    onTouchesDown: e => {
      'worklet';
      if (isUIRuntime() && e.changedTouches[0].x === 50) GestureStateManager.activate(e.handlerTag);
    },
    onActivate: () => { 'worklet'; second.value = 1; },
    onUpdate: e => { 'worklet'; if (e.translationX === 60) second.value = 2; },
    onTouchesUp: e => {
      'worklet';
      if (second.value === 2 && e.numberOfTouches === 0 && e.allTouches.length === 1 && e.allTouches[0].x === 110) {
        second.value = 4;
        GestureStateManager.deactivate(e.handlerTag);
      }
    },
    onDeactivate: e => { 'worklet'; if (!e.canceled && e.numberOfPointers === 1 && second.value === 4) second.value = 3; },
  });
  const tap = Gesture.Tap().onEnd((e, success) => {
    'worklet';
    if (isUIRuntime() && success && e.x === 70 && e.y === 40) taps.value += 1;
  });
  const hold = useLongPressGesture({
    minDuration: 300,
    onActivate: e => { 'worklet'; if (isUIRuntime() && e.duration >= 300) holds.value = 1; },
    onDeactivate: e => { 'worklet'; if (holds.value === 1) holds.value = e.canceled ? 3 : 2; },
  });
  const track = useAnimatedStyle(() => ({left: 40 + sx.value, width: 20 + 20 * a.value}));
  const other = useAnimatedStyle(() => ({left: 40 + sy.value, width: 20 + 20 * b.value}));
  const manualStyle = useAnimatedStyle(() => ({width: 20 + 15 * first.value}));
  const hookStyle = useAnimatedStyle(() => ({width: 20 + 20 * second.value}));
  const tapStyle = useAnimatedStyle(() => ({width: 20 + 20 * taps.value}));
  const holdStyle = useAnimatedStyle(() => ({width: 20 + 20 * holds.value}));
  return <>
    <Pad gesture={pan} label="Pan" style={box(40, 100, 320, 180, '#deebff')} />
    <Pad gesture={modern} label="Pan hook" style={box(420, 100, 320, 180, '#ffe6d1')} />
    <Pad gesture={manual} label="Manual pan" style={box(40, 300, 160, 80, '#d5f2e6')} />
    <Pad gesture={manualHook} label="Manual hook" style={box(230, 300, 160, 80, '#fae6f5')} />
    <Pad gesture={tap} label="Tap" style={[box(430, 300, 140, 80, '#e2ddfa'), {transform: [{translateX: 20}, {scale: .75}]}]} />
    <Pad gesture={hold} label="Long press" style={box(610, 300, 130, 80, '#feebbf')} />
    <Animated.View style={[box(40, 400, 20, 20, '#14745a'), track]} />
    <Animated.View style={[box(40, 440, 20, 20, '#974196'), other]} />
    <Animated.View style={[box(40, 500, 20, 20, '#206644'), manualStyle]} />
    <Animated.View style={[box(230, 500, 20, 20, '#b3416c'), hookStyle]} />
    <Animated.View style={[box(440, 500, 20, 20, '#574bb4'), tapStyle]} />
    <Animated.View style={[box(610, 500, 20, 20, '#b86715'), holdStyle]} />
  </>;
}

function checkBindings() {
  const mod = TurboModuleRegistry.getEnforcing('RNGestureHandlerModule');
  const {getModuleId, updateGestureHandlerConfig} = mod;
  const guarded = runOnUISync(() => {
    'worklet';
    try {
      getModuleId();
    } catch (e) {
      return e.message.includes('gesture binding update');
    }
    return false;
  });
  if (!guarded || !mod.installUIRuntimeBindings()) throw new Error('Wrong gesture runtime guard');
  const tag = 999996;
  const manual = {manualActivation: true, needsPointerData: true};
  mod.createGestureHandler('PanGestureHandler', tag, manual);
  for (const reject of [
    () => mod.setGestureHandlerConfig(tag, {...manual, dispatchesReanimatedEvents: false}),
    () => mod.setGestureHandlerConfig(tag, {manualActivation: true, dispatchesReanimatedEvents: true}),
    () => mod.attachGestureHandler(tag, 2, 5),
    () => mod.attachGestureHandler(tag, 2, 4),
  ]) {
    try {
      reject();
    } catch (e) {
      if (e.message.includes('Manual activation requires Pan touch Worklets')) continue;
      throw e;
    }
    throw new Error('Invalid manual activation accepted');
  }
  const worker = createWorkletRuntime({name: 'gesture-guard'});
  const refused = runOnRuntimeSync(worker, () => {
    'worklet';
    try {
      updateGestureHandlerConfig(tag, {enabled: false});
    } catch (e) {
      return e.message.includes('gesture binding update');
    }
    return false;
  });
  if (!refused) throw new Error('Foreign Worklet accepted');
  const unsupported = () => runOnUISync(() => {
    'worklet';
    updateGestureHandlerConfig(tag, {minPointers: 2});
  });
  unsupported();
  mod.dropGestureHandler(tag);
  mod.createGestureHandler('PanGestureHandler', tag, manual);
  unsupported();
  mod.setGestureHandlerConfig(tag, manual);
  unsupported();
  console.log('Gesture owner and manual activation guards OK');
  return () => mod.dropGestureHandler(tag);
}

function checkQueueLimit() {
  const {updateGestureHandlerConfig} = TurboModuleRegistry.getEnforcing('RNGestureHandlerModule');
  const accepted = runOnUISync(() => {
    'worklet';
    for (let i = 0; i <= 1024; ++i) {
      try {
        updateGestureHandlerConfig(999996, {enabled: i % 2 === 0});
      } catch (e) {
        return e.message.includes('Gesture binding queue full') ? i : -1;
      }
    }
    return -1;
  });
  if (accepted !== 1024) throw new Error(`Unexpected gesture binding capacity: ${accepted}`);
  console.log('Gesture binding queue limit OK');
}

function BindingPads() {
  useEffect(checkBindings, []);
  const progress = useSharedValue(0);
  const distance = useSharedValue(0);
  const enabled = useSharedValue(true);
  const hitSlop = useSharedValue(undefined);
  const activeCursor = useSharedValue('grab');
  const moving = useSharedValue(false);
  const state = useSharedValue(0);
  const leader = Gesture.Pan().minDistance(8)
    .onUpdate(e => { 'worklet'; distance.value = e.translationX; })
    .onEnd((e, ok) => { 'worklet'; if (ok) distance.value = -1; });
  const follower = Gesture.Pan().manualActivation(true)
    .onTouchesMove((e, manager) => {
      'worklet';
      if (e.changedTouches[0].x === 60 + distance.value) {
        progress.value += 1;
        manager.activate();
      }
    })
    .onTouchesUp((e, manager) => {
      'worklet';
      if (distance.value === -1) progress.value += 1;
      manager.end();
    });
  const bound = usePanGesture({
    enabled, hitSlop, activeCursor,
    minDistance: 8,
    onBegin: () => { 'worklet'; state.value = 1; },
    onActivate: () => { 'worklet'; state.value = 2; },
    onTouchesMove: e => {
      'worklet';
      if (e.changedTouches[0].x === 150) {
        moving.value = true;
        enabled.value = false;
        moving.value = false;
      }
    },
    onDeactivate: e => { 'worklet'; state.value = moving.value ? 5 : e.canceled ? 3 : 4; },
  });
  const enable = Gesture.Tap().onEnd(() => {
    'worklet';
    if (!enabled.value && state.value === 3) {
      hitSlop.value = {left: -45};
      hitSlop.value = undefined;
      enabled.value = true;
      state.value = 0;
    } else if (state.value === 4) {
      hitSlop.value = null;
      state.value = 0;
    }
  });
  const orderStyle = useAnimatedStyle(() => ({width: 20 + 20 * progress.value}));
  const boundStyle = useAnimatedStyle(() => ({width: 20 + 20 * state.value}));
  return <>
    <Pad gesture={Gesture.Simultaneous(leader, follower)} label="Simultaneous pans" style={box(40, 100, 320, 180, '#deebff')} />
    <Pad gesture={bound} label="Shared enabled" style={box(420, 100, 320, 180, '#ffe6d1')} />
    <Pad gesture={enable} label="Enable" style={box(420, 300, 160, 80, '#d5f2e6')} />
    <Animated.View style={[box(40, 400, 20, 20, '#14745a'), orderStyle]} />
    <Animated.View style={[box(40, 440, 20, 20, '#974196'), boundStyle]} />
  </>;
}

function WorkletPad() {
  const [revision, setRevision] = useState(0);
  const reset = Gesture.Tap().runOnJS(true).onEnd((e, ok) => {
    if (!ok) return;
    if (revision === 2) checkQueueLimit();
    setRevision(r => r + 1);
  });
  return <GestureHandlerRootView style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{padding: 20, fontSize: 22}}>{`A Gesture worklet ${revision}`}</Text>
    <Pad gesture={reset} label="Replace pads" style={box(600, 15, 140, 50, '#e6e9ed')} />
    {revision === 2 ? <BindingPads /> : <WorkletPads key={revision} />}
  </GestureHandlerRootView>;
}
AppRegistry.registerComponent('WorkletPad', () => WorkletPad);
