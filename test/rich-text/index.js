import React, {useState} from 'react';
import {AppRegistry, Text, View} from 'react-native';

function RichText() {
  const [height, setHeight] = useState(0);
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{height: 80, fontSize: 24}}>A Rich Text {height}</Text>
    <Text onLayout={e => setHeight(e.nativeEvent.layout.height)} style={{fontSize: 18, color: '#00aa00'}}>
      <Text style={{fontWeight: 'bold', fontSize: 40, color: '#ff0000'}}>MMM</Text>MMM<Text style={{fontWeight: 'bold', fontSize: 40, color: '#0000ff'}}>MMM</Text>한글
    </Text>
    <View style={{height: 4, backgroundColor: '#ff00ff'}} />
    <View style={{position: 'absolute', top: 320, width: 160, height: 100, borderRadius: 24,
      borderWidth: 8, borderColor: '#9933ff', backgroundColor: '#dddddd'}} />
    <View style={{position: 'absolute', left: 200, top: 320, width: 160, height: 100,
      borderTopWidth: 3, borderRightWidth: 5, borderBottomWidth: 7, borderLeftWidth: 9,
      borderTopColor: '#ff0000', borderRightColor: '#00ff00', borderBottomColor: '#0000ff',
      borderLeftColor: '#ffff00', backgroundColor: '#dddddd'}} />
    <View style={{position: 'absolute', top: 320, left: 400, width: 160, height: 100, overflow: 'hidden',
      borderWidth: 8, borderColor: '#9933ff', borderRadius: 24}}>
      <View style={{position: 'absolute', left: -20, top: -20, width: 200, height: 140, backgroundColor: '#00ff00'}} />
    </View>
    <View style={{position: 'absolute', left: 20, top: 450, width: 300, height: 2,
      borderTopWidth: 1, borderTopColor: '#ff0000', borderBottomWidth: 1, borderBottomColor: '#0000ff'}} />
    <View style={{position: 'absolute', top: 200, flexDirection: 'row'}}>
      {['tail', 'clip'].map(mode => <Text key={mode} numberOfLines={1} ellipsizeMode={mode}
        style={{width: 150, fontSize: 28, color: '#000000'}}>MMMMMMMMMMMMMMMMMMMMMMM</Text>)}
    </View>
  </View>;
}
AppRegistry.registerComponent('RichText', () => RichText);
