import React, {useEffect, useState} from 'react';
import {AppRegistry, Text, View} from 'react-native';

const cells = Array.from({length: 100}, (_, i) => (
  <View key={i} style={{position: 'absolute', left: 4 + (i % 10) * 80, top: 4 + Math.floor(i / 10) * 60,
    width: 72, height: 52, borderRadius: 10, backgroundColor: '#23486b', justifyContent: 'center'}}>
    <Text style={{fontSize: 14, color: 'white', textAlign: 'center'}}>Item {i}</Text>
  </View>
));

function Motion() {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    let id;
    function advance() {
      setFrame(value => value + 1);
      id = requestAnimationFrame(advance);
    }
    id = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(id);
  }, []);
  return <View style={{flex: 1}}>
    {cells}
    <View style={{position: 'absolute', left: (frame * 5) % 760, top: 270, width: 40, height: 60, backgroundColor: '#fc4'}} />
  </View>;
}
AppRegistry.registerComponent('Motion', () => Motion);
