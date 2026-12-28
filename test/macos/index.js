import React, {useState} from 'react';
import {AppRegistry, Text, View} from 'react-native';

function Counter() {
  const [value, setValue] = useState(28);
  return <View style={{padding: 20}}>
    <Text onPress={() => setValue(global.addSeven(value))}>Result: {value}</Text>
  </View>;
}

AppRegistry.registerComponent('Counter', () => Counter);
