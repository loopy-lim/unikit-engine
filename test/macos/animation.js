import React, {useEffect, useRef, useState} from 'react';
import {Animated, AppRegistry, Easing, Pressable, ScrollView, Text, View} from 'react-native';

function AnimationCheck() {
  const x = useRef(new Animated.Value(0)).current;
  const [done, setDone] = useState(false);
  const phases = useRef([]).current;
  const [result, setResult] = useState('Idle');
  const lastOffset = useRef(0);
  useEffect(() => {
    const task = Animated.timing(x, {duration: 1600, toValue: 240, easing: Easing.linear, useNativeDriver: true});
    let block;
    const start = setTimeout(() => {
      task.start(({finished}) => { if (finished) setDone(true); });
      block = setTimeout(() => {
        globalThis.__markBusy(true);
        const until = Date.now() + 850;
        while (Date.now() < until) {}
        globalThis.__markBusy(false);
      }, 350);
    }, 1100);
    return () => { clearTimeout(start); clearTimeout(block); task.stop(); };
  }, [x]);
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Animated.View testID="layer" style={{position: 'absolute', left: 40, top: 140, width: 100, height: 100,
      overflow: 'hidden', backgroundColor: '#ff0000', transform: [{translateX: x}]}}>
      <View style={{width: 70, height: 70, left: 15, top: 15, backgroundColor: done ? '#00ff00' : '#0000ff'}} />
    </Animated.View>
    <Text>{done ? 'Completed' : 'Running'}</Text>
    <Text>{result}</Text>
    <ScrollView style={{position: 'absolute', left: 20, top: 280, width: 200, height: 120}}
      onTouchCancel={() => phases.push('cancel')}
      onScrollBeginDrag={() => phases.push('drag')}
      onScroll={e => { lastOffset.current = e.nativeEvent.contentOffset.y; }}
      onScrollEndDrag={() => phases.push('release')}
      onMomentumScrollBegin={() => phases.push('coast')}
      onMomentumScrollEnd={e => {
        phases.push('stop');
        const offset = Math.round(e.nativeEvent.contentOffset.y);
        if (Math.round(lastOffset.current) !== offset) throw new Error('Missing final scroll event');
        setResult(`${phases.join('-')}:${offset}`);
      }}>
      <Pressable onPress={() => { throw new Error('Drag fired press'); }} style={{height: 900}}>
        <View style={{height: 120, backgroundColor: '#ffff00'}} />
        <View style={{height: 780, backgroundColor: '#ff00ff'}} />
      </Pressable>
    </ScrollView>
  </View>;
}
AppRegistry.registerComponent('AnimationCheck', () => AnimationCheck);
