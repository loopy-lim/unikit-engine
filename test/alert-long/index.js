import React, {useState} from 'react';
import {Alert, AppRegistry, Text, View} from 'react-native';

let report;
const message = Array.from({length: 60}, (_, i) => `Line ${i + 1}: Please check your draft.`).join('\n');
Alert.alert('Read this first', message, Array.from({length: 32}, (_, i) => ({
  text: `Choice ${i + 1}`,
  isPreferred: i === 31,
  onPress: () => report(i + 1),
})));

function LongAlert() {
  const [answer, setAnswer] = useState(0);
  report = setAnswer;
  return <View style={{flex: 1, backgroundColor: '#ffffff'}}>
    <Text style={{fontSize: 24}}>{`A Long answer=${answer}`}</Text>
  </View>;
}
AppRegistry.registerComponent('LongAlert', () => LongAlert);
