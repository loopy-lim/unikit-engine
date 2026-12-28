import React, {useState} from 'react';
import {AppRegistry, LayoutAnimation, Pressable, Text, View} from 'react-native';

const config = LayoutAnimation.create(800, 'linear', 'opacity');
const delayed = {...config, update: {...config.update, delay: 320}, delete: {...config.delete, delay: 320}};
function LayoutTransitions() {
  const [right, setRight] = useState(false);
  const [ended, setEnded] = useState(0);
  const [failed, setFailed] = useState(0);
  const [hits, setHits] = useState(0);
  const [narrow, setNarrow] = useState(false);
  const [scaled, setScaled] = useState(false);
  const success = () => setEnded(n => n + 1);
  const failure = () => setFailed(n => n + 1);
  const buttons = [
    ['Toggle', () => {
      LayoutAnimation.configureNext(config, success, failure);
      setRight(v => !v);
    }],
    ['Native', () => {
      global.nativeFabricUIManager.configureNextLayoutAnimation(config, success, failure);
      setRight(v => !v);
    }],
    ['Reject', () => global.nativeFabricUIManager.configureNextLayoutAnimation(
      {duration: -50, update: {type: 'linear'}}, success, failure)],
    ['Arm', () => global.nativeFabricUIManager.configureNextLayoutAnimation(config, success, failure)],
    ['Delay', () => {
      global.nativeFabricUIManager.configureNextLayoutAnimation(delayed, success, failure);
      setRight(false);
    }],
  ];
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{fontSize: 24, height: 60, padding: 12}}>{`A Transitions ${+right} done=${ended} fail=${failed} hits=${hits}`}</Text>
    <View style={{flexDirection: 'row'}}>
      {buttons.map(([name, run]) => <Pressable key={name} onPress={run}
        style={{width: 160, height: 52, backgroundColor: '#e5eef7'}}>
        <Text style={{padding: 12, fontSize: 18}}>{name}</Text>
      </Pressable>)}
    </View>
    <Pressable onPress={() => setHits(n => n + 1)} style={{position: 'absolute', top: 170,
      left: right ? 450 : 50, width: 120, height: 80, backgroundColor: '#14745a'}} />
    {right && <View style={{position: 'absolute', left: 50, top: 320, width: 120, height: 80, backgroundColor: '#0000ff'}} />}
    <View style={{position: 'absolute', left: 340, top: 320, width: 120, height: 80, backgroundColor: '#ca4848'}} />
    <Pressable style={{position: 'absolute', left: 600, top: 320, width: 150, height: 52, backgroundColor: '#e5eef7'}}
      onPress={() => {
        LayoutAnimation.configureNext(LayoutAnimation.Presets.spring);
        setNarrow(v => !v);
      }}><Text style={{padding: 12, fontSize: 18}}>Spring</Text></Pressable>
    <Pressable style={{position: 'absolute', left: 600, top: 400, width: 150, height: 52, backgroundColor: '#e5eef7'}}
      onPress={() => {
        LayoutAnimation.configureNext(LayoutAnimation.create(750, 'easeInEaseOut', 'scaleXY'));
        setScaled(v => !v);
      }}><Text style={{padding: 12, fontSize: 18}}>Scale</Text></Pressable>
    <View style={{position: 'absolute', left: 50, top: 470, width: narrow ? 8 : 128, height: 80, backgroundColor: '#ef8521'}} />
    <View style={{position: 'absolute', left: 190, top: 470, width: narrow ? 48 : 128, height: 80, backgroundColor: '#6534ac'}} />
    {scaled && <View style={{position: 'absolute', left: 340, top: 470, width: 120, height: 80, backgroundColor: '#15559b'}} />}
  </View>;
}
AppRegistry.registerComponent('LayoutTransitions', () => LayoutTransitions);
