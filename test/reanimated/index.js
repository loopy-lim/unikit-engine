import React, {useEffect} from 'react';
import {AppRegistry, View} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';

function Slide() {
  const position = useSharedValue(40);
  const style = useAnimatedStyle(() => ({left: position.value}));
  useEffect(() => {
    position.value = withTiming(360, {duration: 1000});
  }, [position]);
  return (
    <View style={{flex: 1, backgroundColor: '#102338'}}>
      <Animated.View style={[{position: 'absolute', top: 300, width: 64, height: 64, backgroundColor: '#57d9b1'}, style]} />
    </View>
  );
}

AppRegistry.registerComponent('Slide', () => Slide);
