import React, {useEffect, useState} from 'react';
import {AppRegistry, Pressable, Text, View} from 'react-native';
import Animated, {makeMutable, useAnimatedStyle, useFrameCallback, useSharedValue, withRepeat, withTiming} from 'react-native-reanimated';
import {runOnUISync} from 'react-native-worklets';

const frames = makeMutable([0, 0, 0]);
const completions = makeMutable([0, 0, 0]);
let sequence = 0;

function increment(counter, index) {
  'worklet';
  const next = counter.value.slice();
  next[index]++;
  counter.value = next;
}

function Repeater() {
  const [index] = useState(() => sequence++);
  const x = useSharedValue(40);
  useFrameCallback(() => increment(frames, index));
  useEffect(() => {
    x.value = withRepeat(withTiming(440, {duration: 260}, done => {
      if (done) increment(completions, index);
    }), -1, true);
  }, [index, x]);
  const style = useAnimatedStyle(() => ({left: x.value}));
  const report = () => {
    const text = runOnUISync(() => {
      'worklet';
      return frames.value.join(',') + '/' + completions.value.join(',');
    });
    console.log(`Repeat sample ${index} ${text}`);
  };
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{fontSize: 24, padding: 12}}>{`A Repeater ${index}`}</Text>
    <Pressable style={{position: 'absolute', left: 40, top: 100, width: 200, height: 60, backgroundColor: '#d8eaff'}} onPress={report}>
      <Text style={{padding: 12, fontSize: 18}}>Report</Text>
    </Pressable>
    <Animated.View style={[{position: 'absolute', top: 220, width: 128, height: 80, backgroundColor: '#14745a'}, style]} />
  </View>;
}

AppRegistry.registerComponent('Repeater', () => Repeater);
