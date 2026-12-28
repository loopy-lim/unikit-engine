import React, {useState} from 'react';
import {AppRegistry, Dimensions, PixelRatio, Pressable, Text, useWindowDimensions, View} from 'react-native';

const initial = Dimensions.get('window');
function Viewport() {
  const {width, height, scale} = useWindowDimensions();
  const screen = Dimensions.get('screen');
  const [presses, setPresses] = useState(0);
  const [layout, setLayout] = useState('');
  const label = `${width}x${height} @${scale} pixel=${PixelRatio.get()} screen=${screen.width}x${screen.height} start=${initial.width}x${initial.height}@${initial.scale} hits=${presses} layout=${layout}`;
  return <View style={{flex: 1, backgroundColor: '#123456'}} onLayout={event => {
    const {width: w, height: h} = event.nativeEvent.layout;
    setLayout(`${w}x${h}`);
  }}>
    <Text style={{color: 'white', fontSize: 20}}>{label}</Text>
    <View style={{position: 'absolute', left: 0, top: 120, width: '50%', height: 24, backgroundColor: '#ff9900'}} />
    <Pressable onPress={() => setPresses(n => n + 1)} style={{position: 'absolute', left: width - 112, top: height - 80, width: 96, height: 64, backgroundColor: '#00cc88'}} />
  </View>;
}
AppRegistry.registerComponent('Viewport', () => Viewport);
