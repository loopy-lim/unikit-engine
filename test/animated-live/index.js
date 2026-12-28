import React, {useState} from 'react';
import {AppRegistry, Pressable, Text, View} from 'react-native';
import Animated, {useAnimatedStyle, useFrameCallback, useSharedValue, withSpring, withTiming} from 'react-native-reanimated';

function AnimatedLive() {
  const [step, setStep] = useState(0);
  const [total, setTotal] = useState(0);
  const frames = useSharedValue(0);
  const counter = useFrameCallback(() => {
    frames.value += 1;
  }, false);
  const x = useSharedValue(40);
  const width = useSharedValue(128);
  const style = useAnimatedStyle(() => ({left: x.value, width: width.value}));
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{fontSize: 24, padding: 12}}>{`A Animation step=${step} frames=${total}`}</Text>
    <Pressable style={{position: 'absolute', top: 80, left: 300, width: 160, height: 60, backgroundColor: '#d8eaff'}}
      onPress={() => counter.setActive(true)}><Text style={{padding: 12}}>Count frames</Text></Pressable>
    <Pressable style={{position: 'absolute', top: 80, left: 500, width: 160, height: 60, backgroundColor: '#ebecd0'}}
      onPress={() => {counter.setActive(false); setTotal(frames.value);}}><Text style={{padding: 12}}>Show count</Text></Pressable>
    <Pressable style={{position: 'absolute', left: 40, top: 80, width: 220, height: 60, backgroundColor: '#cee1fa'}}
      onPress={() => {
        if (step === 0) x.value = withTiming(440, {duration: 850});
        else if (step === 1) width.value = withSpring(8, {mass: 1, stiffness: 140, damping: 9});
        else x.value = withTiming(40, {duration: 1500});
        setStep(s => s + 1);
      }}>
      <Text style={{fontSize: 20, padding: 12}}>Animate</Text>
    </Pressable>
    <Animated.View style={[{position: 'absolute', top: 220, height: 80, backgroundColor: '#14745a'}, style]} />
  </View>;
}
AppRegistry.registerComponent('AnimatedLive', () => AnimatedLive);
