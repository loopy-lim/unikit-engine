import React, {useEffect, useState} from 'react';
import {AccessibilityInfo, AppRegistry, Pressable, Text, View} from 'react-native';
import Animated, {ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming} from 'react-native-reanimated';
import {scheduleOnRN} from 'react-native-worklets';

function Track({name, x}) {
  const style = useAnimatedStyle(() => ({left: x.value}));
  return <View style={{height: 96}}>
    <Text style={{paddingLeft: 40, fontSize: 18}}>{name}</Text>
    <Animated.View style={[{position: 'absolute', top: 32, width: 96, height: 48, backgroundColor: '#14745a'}, style]} />
  </View>;
}

function MotionPreference() {
  const reduced = useReducedMotion();
  const [live, setLive] = useState('-');
  const [done, setDone] = useState(0);
  const normal = useSharedValue(40);
  const system = useSharedValue(40);
  const always = useSharedValue(40);
  const never = useSharedValue(40);
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setLive);
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setLive);
    return () => sub.remove();
  }, []);
  function finish(ok) {
    setDone(n => ok ? n + 1 : -100);
  }
  function move() {
    const to = done === 0 ? 440 : 40;
    const complete = ok => {
      'worklet';
      scheduleOnRN(finish, ok);
    };
    normal.value = withTiming(to, {duration: 1200}, complete);
    system.value = withTiming(to, {duration: 1200, reduceMotion: ReduceMotion.System}, complete);
    always.value = withTiming(to, {duration: 1200, reduceMotion: ReduceMotion.Always}, complete);
    never.value = withTiming(to, {duration: 1200, reduceMotion: ReduceMotion.Never}, complete);
  }
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{height: 60, padding: 12, fontSize: 20}}>{`A Motion startup=${+reduced} live=${live === '-' ? '-' : +live} done=${done}`}</Text>
    <Pressable onPress={move} style={{marginLeft: 40, width: 200, height: 60, backgroundColor: '#d8eaff'}}>
      <Text style={{padding: 14, fontSize: 18}}>Move</Text>
    </Pressable>
    <Track name="Default" x={normal} />
    <Track name="System" x={system} />
    <Track name="Always" x={always} />
    <Track name="Never" x={never} />
  </View>;
}
AppRegistry.registerComponent('MotionPreference', () => MotionPreference);
