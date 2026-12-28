import React, {useState} from 'react';
import {AppRegistry, Text, View} from 'react-native';
import {GestureDetector, GestureHandlerRootView, useLongPressGesture, useTapGesture} from 'react-native-gesture-handler';
import {useSharedValue} from 'react-native-reanimated';
import {scheduleOnRN} from 'react-native-worklets';

function Discrete() {
  const [result, setResult] = useState({count: 0, events: 'ready'});
  const events = useSharedValue('');
  const start = useSharedValue(0);
  function report(value) {
    setResult(old => ({count: old.count + 1, events: value}));
  }
  const callbacks = {
    onBegin(e) {
      'worklet';
      start.value = e.x;
      events.value = 'begin';
      if (e.x === 60) throw new Error('Synthetic begin failure');
    },
    onTouchesDown() {
      'worklet';
      events.value += ' down';
      if (start.value === 120) throw new Error('Synthetic down failure');
      if (start.value === 360) {
        const end = performance.now() + 200;
        while (performance.now() < end) {}
      }
    },
    onTouchesMove() {
      'worklet';
      events.value += ' move';
      if (start.value === 420) throw new Error('Synthetic move failure');
    },
    onTouchesUp() {
      'worklet';
      events.value += ' up';
      if (start.value === 180) throw new Error('Synthetic up failure');
    },
    onTouchesCancel() {
      'worklet';
      events.value += ' cancel';
    },
    onActivate() {
      'worklet';
      events.value += ' active';
      if (start.value === 240 || start.value === 360) throw new Error('Synthetic activate failure');
    },
    onDeactivate(e) {
      'worklet';
      events.value += e.canceled ? ' aborted' : ' end';
    },
    onFinalize(e) {
      'worklet';
      scheduleOnRN(report, events.value + (e.canceled ? ' failed' : ' success'));
    },
  };
  const hold = minDuration => ({...callbacks, minDuration});
  const immediate = useLongPressGesture(hold(0));
  const tap = useTapGesture(callbacks);
  const timed = useLongPressGesture(hold(30));
  return <GestureHandlerRootView style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{height: 100, fontSize: 19, padding: 10}}>{`A Discrete ${result.count} ${result.events}`}</Text>
    {[immediate, tap, timed].map((gesture, i) => <GestureDetector gesture={gesture} key={i}>
      <View style={{width: 540, height: 120, backgroundColor: ['#cde7df', '#d0e7fa', '#ffe1d1'][i]}}>
        <Text style={{fontSize: 22, padding: 20}}>{['Immediate hold', 'Tap', 'Timed hold'][i]}</Text>
      </View>
    </GestureDetector>)}
  </GestureHandlerRootView>;
}
AppRegistry.registerComponent('Discrete', () => Discrete);
