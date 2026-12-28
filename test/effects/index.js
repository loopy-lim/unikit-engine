import React, {useState} from 'react';
import {AppRegistry, Text, View} from 'react-native';

const box = {position: 'absolute', height: 60, backgroundColor: '#ffffff'};
const redBlue = {...box, left: 20, top: 170, width: 200, backgroundColor: '#ffee00',
  experimental_backgroundImage: 'linear-gradient(to right, #ff0000, #0000ff)'};

const hint = {positions: ['20%']};
const red = {color: 'red'};
const blue = {color: 'blue'};
const tile = { ...box, top: 510, width: 120, backgroundColor: '#aaee22',
  backgroundImage: 'linear-gradient(to right, red 50%, blue 50%)'};

function Effects() {
  const [height, setHeight] = useState(0);
  return <View style={{flex: 1, backgroundColor: '#ffffff'}}>
    <Text onLayout={e => setHeight(e.nativeEvent.layout.height)}
      style={{position: 'absolute', left: 40, top: 440, height: 60, fontSize: 32, color: '#102040'}}>A Effects {height}</Text>
    <View style={{...box, left: 20, top: 70, width: 160, borderRadius: 8,
      boxShadow: '0 4px 6px -1px #0000001a, 0 2px 4px -2px #0000001a'}} />
    <View style={{...box, left: 220, top: 70, width: 120, boxShadow: '0 0 0 4px #00aa00'}} />
    <View style={{...box, left: 380, top: 70, width: 120, boxShadow: 'inset 0 0 0 4px #ff0000'}} />
    <View style={{...box, left: 540, top: 70, width: 120, boxShadow: [
      {offsetX: 0, offsetY: 0, blurRadius: 0, spreadDistance: 3, color: '#0000ff', inset: false},
      {offsetX: 0, offsetY: 6, blurRadius: 0, spreadDistance: 0, color: '#00000000'}]}} />
    <View style={redBlue} />
    <View style={{...box, left: 240, top: 170, width: 60,
      backgroundImage: 'linear-gradient(45deg, #ff0000, #0000ff)'}} />
    <View style={{...box, left: 320, top: 170, width: 120,
      experimental_backgroundImage: 'linear-gradient(to bottom right, #ff0000, #0000ff)'}} />
    <View style={{...box, left: 460, top: 170, width: 120, backgroundColor: '#ffee00',
      experimental_backgroundImage: 'radial-gradient(circle closest-side at 30% 40%, #ffffff, #000000)'}} />
    <View style={{...box, left: 620, top: 170, width: 120, borderWidth: 6, borderColor: '#00ff00',
      experimental_backgroundImage: 'linear-gradient(to right, #ff0000, #0000ff)'}} />
    <View style={{...box, left: 20, top: 270, width: 120, shadowColor: '#000000',
      shadowOffset: {width: 6, height: 6}, shadowOpacity: 1, shadowRadius: 0}} />
    <View style={{...box, left: 160, top: 270, width: 120, shadowColor: '#000000',
      shadowOffset: {width: 0, height: 0}, shadowOpacity: 0.5, shadowRadius: 4}} />
    <View style={{...box, left: 320, top: 270, width: 120, backgroundImage:
      'linear-gradient(to right, rgba(255,0,0,0.5), rgba(255,0,0,0.5)), linear-gradient(#0000ff, #0000ff)'}} />
    <View style={{...box, left: 460, top: 270, width: 200,
      experimental_backgroundImage: 'linear-gradient(to right, #ff0000 25%, #0000ff 75%)'}} />
    <View style={{...box, left: 680, top: 270, width: 100,
      experimental_backgroundImage: 'linear-gradient(to right, #ff0000, 20%, #0000ff)'}} />
    <View style={{...box, left: 20, top: 360, width: 100, boxShadow: '0 5px 0 0'}} />
    <View style={{...box, left: 160, top: 360, width: 100, boxShadow: '0 5px 0 0 transparent'}} />
    <View style={{...box, left: 320, top: 360, width: 100,
      backgroundImage: 'linear-gradient(to right, red, transparent 50%, blue)'}} />
    <View style={{...box, left: 460, top: 360, width: 100, shadowOpacity: 1, shadowColor: 'transparent',
      shadowRadius: 0, shadowOffset: {width: 0, height: 5}}} />
    {[[hint, red, blue], [red, hint], [red, hint, hint, blue]].map((colorStops, i) =>
      <View key={i} style={{...box, left: 600+i*60, top: 360, width: 50, backgroundColor: '#aaee22',
        backgroundImage: [{type: 'linear-gradient', direction: 'to right', colorStops}]}} />)}
    <View style={{...box, left: 600, top: 440, width: 80, height: 40, backgroundColor: '#112233',
      boxShadow: Array.from({length: 33}, () => ({offsetX: 8, offsetY: 0, color: 'red'}))}} />
    <View style={{...box, left: 710, top: 440, width: 70, height: 40, backgroundColor: '#112233',
      backgroundImage: [{type: 'linear-gradient', colorStops: Array.from({length: 65}, () => red)}]}} />
    <View style={{...tile, left: 20, backgroundSize: '50% 50%', backgroundPosition: 'center', backgroundRepeat: 'no-repeat'}} />
    <View style={{...tile, left: 160, backgroundSize: '40px 30px', backgroundPosition: '10px 10px', backgroundRepeat: 'repeat-x'}} />
    <View style={{...tile, left: 300, backgroundSize: '45px 100%', backgroundRepeat: 'space no-repeat'}} />
    <View style={{...tile, left: 440, backgroundSize: '37px 100%', backgroundRepeat: 'round no-repeat'}} />
    <View style={{...tile, left: 580, backgroundSize: '50% 50%', backgroundRepeat: 'no-repeat', backgroundPosition: 'right bottom'}} />
    <View style={{...tile, left: 710, width: 80, backgroundSize: '40px 20px', backgroundPosition: 'right 6px bottom 8px', backgroundRepeat: 'no-repeat'}} />
  </View>;
}
AppRegistry.registerComponent('Effects', () => Effects);
