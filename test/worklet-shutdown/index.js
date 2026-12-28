import React, {useRef} from 'react';
import {getNodeFromPublicInstance} from 'react-native/Libraries/ReactNative/ReactFabricPublicInstance/ReactFabricPublicInstance';
import {AppRegistry, Pressable, Text, View} from 'react-native';
import {isUIRuntime, runOnUISync, scheduleOnRN, scheduleOnUI} from 'react-native-worklets';

function report(sequence) {
  const result = runOnUISync(() => {
    'worklet';
    return isUIRuntime() ? sequence + 8 : -1;
  });
  console.log(`Worklet round trip ${sequence} result ${result}`);
}

export function WorkletShutdown({sequence, keepOnUI = false}) {
  const attempts = useRef(0);
  const ref = useRef(null);
  const schedule = () => {
    const attempt = ++attempts.current;
    const wrapper = getNodeFromPublicInstance(ref.current);
    if (!wrapper) throw new Error('No shadow node');
    const callback = (result, kept) => {
      if (!wrapper) throw new Error('Lost shadow node');
      if (kept) console.log('UI global callback');
      console.log('Held shadow', typeof wrapper);
      report(result);
    };
    scheduleOnUI(() => {
      'worklet';
      if (sequence) sequence.value += 1;
      const deadline = performance.now() + 450;
      while (performance.now() < deadline) {}
      const result = sequence ? sequence.value : attempt;
      if (keepOnUI) {
        globalThis.callbackAtShutdown = callback;
        scheduleOnRN(globalThis.callbackAtShutdown, result, isUIRuntime());
      } else {
        scheduleOnRN(callback, result);
      }
    });
    console.log('Worklet round trip queued');
  };
  return <View ref={ref} collapsable={false} style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{fontSize: 24, padding: 12}}>A Worklet shutdown</Text>
    <Pressable style={{position: 'absolute', left: 40, top: 100, width: 200, height: 60, backgroundColor: '#d8eaff'}}
      onPress={schedule}>
      <Text style={{padding: 12, fontSize: 18}}>Schedule callback</Text>
    </Pressable>
  </View>;
}
AppRegistry.registerComponent('WorkletShutdown', () => WorkletShutdown);
AppRegistry.registerComponent('HeldShutdown', () => () => <WorkletShutdown keepOnUI />);
