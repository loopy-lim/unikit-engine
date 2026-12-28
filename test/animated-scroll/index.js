import React, {useState} from 'react';
import {AppRegistry, Pressable, Text, View} from 'react-native';
import Animated, {useAnimatedScrollHandler, useAnimatedStyle, useSharedValue} from 'react-native-reanimated';

function AnimatedScroll() {
  const [revision, setRevision] = useState(0);
  const offset = useSharedValue(0);
  const phase = useSharedValue(0);
  const handler = useAnimatedScrollHandler({
    onBeginDrag(e, ctx) {
      ctx.start = e.contentOffset.y;
      phase.value = 1;
    },
    onScroll(e, ctx) {
      if (ctx.start === 60 && e.contentOffset.y === 88) throw new Error('Synthetic scroll failure');
      offset.value = e.contentSize.height === 900 && e.layoutMeasurement.height === 360 && e.contentOffset.x === 0
        ? e.contentOffset.y : -1000;
    },
    onEndDrag(e, ctx) {
      const y = e.contentOffset.y;
      if (ctx.start < y && e.velocity.x === 0 && e.targetContentOffset.y >= y) {
        phase.value = 2;
        ctx.target = e.targetContentOffset.y;
      }
    },
    onMomentumBegin() {
      if (phase.value === 2) phase.value = 3;
    },
    onMomentumEnd(e, ctx) {
      if (phase.value === 3 && ctx.target === e.contentOffset.y) phase.value = 4;
    },
  });
  const marker = useAnimatedStyle(() => ({left: 40 + offset.value, width: 20 + phase.value * 20}));
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{fontSize: 22, padding: 12}}>{`A Scroll worklet ${revision}`}</Text>
    <Animated.ScrollView key={revision >= 2 ? 'new' : 'original'} onScroll={revision === 1 ? undefined : handler} scrollEventThrottle={10000}
      style={{position: 'absolute', left: 40, top: 100, width: 320, height: 360}}>
      <View style={{height: 900, backgroundColor: '#d7e9fa'}}>
        <View style={{marginTop: 280, height: 16, backgroundColor: '#cb5034'}} />
        <View style={{marginTop: 524, height: 16, backgroundColor: '#cb5034'}} />
      </View>
    </Animated.ScrollView>
    <Pressable onPress={() => setRevision(n => n + 1)}
      style={{position: 'absolute', left: 410, top: 100, width: 210, height: 60, backgroundColor: '#d3e5d8'}}>
      <Text style={{fontSize: 18, padding: 12}}>{revision === 0 ? 'Remove handler' : 'Replace scroller'}</Text>
    </Pressable>
    <Animated.View style={[{position: 'absolute', top: 490, height: 36, backgroundColor: '#14745a'}, marker]} />
  </View>;
}
AppRegistry.registerComponent('AnimatedScroll', () => AnimatedScroll);
