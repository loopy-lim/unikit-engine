import React, {useEffect, useState} from 'react';
import {AppRegistry, Text, View} from 'react-native';
import {workload} from './work';

const cells = Array.from({length: 100}, (_, i) => (
  <View key={i} style={{width: 32, height: 24, margin: 2, borderRadius: 4, backgroundColor: '#23486b', alignItems: 'center', justifyContent: 'center'}}>
    <Text style={{color: '#ffffff', fontSize: 14}}>{i}</Text>
  </View>
));
function App() {
  const [count, setCount] = useState(0);
  useEffect(() => { workload(setCount); }, []);
  return <View style={{flex: 1, backgroundColor: '#ffffff', justifyContent: 'center', alignItems: 'center'}}>
    <View style={{width: 360, flexDirection: 'row', flexWrap: 'wrap'}}>{cells}</View>
    <View style={{width: 360, height: 24, backgroundColor: '#e0e8ee'}}>
      <View style={{width: count * 3, height: 24, backgroundColor: '#ffcc44'}} />
    </View>
    <Text style={{fontSize: 18, color: '#23486b'}}>{count}</Text>
  </View>;
}
AppRegistry.registerComponent('ResourceProbe', () => App);
