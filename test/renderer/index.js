import React, {useState} from 'react';
import {AppRegistry, Pressable, Text, View} from 'react-native';

function Renderer() {
  const [step, advance] = useState(0);
  return <View style={{flex: 1, backgroundColor: '#f6f7fa'}}>
    <Text style={{height: 64, padding: 16, fontSize: 24, color: '#102040'}}>Renderer</Text>
    <Pressable onPress={() => advance(n => (n+1)%4)} style={{marginLeft: 30, width: 140, height: 60, backgroundColor: '#305190'}}>
      <Text style={{color: 'white', fontSize: 18, padding: 16}}>Advance</Text>
    </Pressable>
    <View style={{width: 440, height: 210, left: 70, top: 170, position: 'absolute', overflow: 'hidden', borderRadius: 14, backgroundColor: '#cfe6ee'}}>
      <View style={{width: 180, height: 100, top: 40, left: 100, backgroundColor: '#764190'}} />
      {step !== 2 && <View style={{width: 100, height: 100, position: 'absolute', left: 10, top: 20,
        transform: [{translateX: [0, 140, 0, 365][step]}, {rotate: step === 1 ? '16deg' : '0deg'}],
        backgroundColor: '#fd8422', opacity: step === 1 ? 0.7 : 1, borderRadius: 8}}>
        <View style={{width: 44, height: 40, left: 80, top: 75, backgroundColor: '#225544'}} />
      </View>}
    </View>
    {step !== 2 && <View style={{position: 'absolute', left: 280, top: 330, width: '15%', height: 32,
      backgroundColor: '#aaee22', backgroundSize: '50% 16px', backgroundRepeat: 'repeat-y',
      backgroundPosition: 'center', backgroundImage: 'linear-gradient(to bottom, red 50%, blue 50%)',
      transform: [{scaleX: -1.25}], boxShadow: '8px 8px 8px #253753'}} />}
    <View style={{position: 'absolute', top: 176, left: 522, width: 90, height: 140, overflow: 'hidden'}}>
      <View style={{width: 56, height: 48, top: 8, left: 8, borderRadius: 6, backgroundColor: '#ffee00',
        boxShadow: step === 2 ? undefined : [{offsetX: 14, offsetY: 4, blurRadius: 0, color: '#5122ab'}],
        backgroundImage: step === 2 ? undefined : 'linear-gradient(to right, #ff0000 25%, #0000ff 75%)'}} />
      <View style={{width: 60, height: 36, left: 8, top: 26, backgroundColor: '#ffffff', shadowColor: '#0033aa',
        shadowOpacity: step === 2 ? 0 : 1, shadowRadius: 4, shadowOffset: {width: 12, height: 4}}} />
    </View>
    {[[{invert: 1}], 'grayscale(100%)', [{opacity: 0.5}], [{blur: 4}],
      [{dropShadow: {offsetX: 9, offsetY: 0, standardDeviation: 0, color: '#0000ff'}}],
      [{brightness: 0.5}, {invert: 1}], [{hueRotate: '90deg'}]].map((filter, i) =>
      <View key={i} style={{position: 'absolute', left: 70 + i * 70, top: 388, width: 60, height: 48,
        filter: step === 2 ? undefined : filter}}>
        <View style={{position: 'absolute', top: 8, left: 8, width: 32, height: 32,
          backgroundColor: step === 1 ? '#00ff00' : '#ff0000'}} />
      </View>)}
    <View style={{position: 'absolute', left: 560, top: 396, width: 16, height: 32, backgroundColor: '#ff0000',
      filter: step === 2 ? undefined : [{blur: 0}, {dropShadow: {offsetX: 10, offsetY: 0, color: '#0000ff', standardDeviation: 0}}]}} />
    <View style={{position: 'absolute', left: 560, top: 330, width: 8, height: 8, filter: [{blur: 333}]}} />
  </View>;
}
AppRegistry.registerComponent('Renderer', () => Renderer);
