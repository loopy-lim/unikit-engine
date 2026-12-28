import React, {useState} from 'react';
import {Alert, AppRegistry, Appearance, Pressable, Text, TextInput, TurboModuleRegistry, View} from 'react-native';

function Alerts() {
  const [events, setEvents] = useState('');
  const record = name => setEvents(old => old + name);
  function confirm() {
    record('Q');
    Alert.alert('Discard changes?', 'Your unsaved edits will be lost.', [
      {text: 'Discard', style: 'destructive', onPress: () => record('D')},
      {text: 'Cancel', style: 'cancel', onPress: () => record('C')},
      {text: 'Keep editing', isPreferred: true, onPress: () => record('K')},
    ]);
  }
  function queue() {
    record('P');
    Alert.alert('First notice', 'An update is available.', [{text: 'Continue', onPress: () => {
      record('1');
      Alert.alert('Follow up', 'All notices read.', [{text: 'Finish', onPress: () => record('3')}]);
    }}]);
    Alert.alert('Second notice', 'Review the update.', [{text: 'Next', onPress: () => record('2')}]);
  }
  function choices() {
    record('L');
    Alert.alert('Choose an item', 'The selected item will be added to your list.',
      Array.from({length: 32}, (_, i) => ({
        text: `Item ${i + 1}`,
        onPress: () => record(`:${i + 1}`),
      })), {userInterfaceStyle: 'dark'});
  }
  function limits() {
    const manager = TurboModuleRegistry.getEnforcing('AlertManager');
    const reject = (invoke, part) => {
      try {
        invoke();
      } catch (error) {
        if (error.message.includes(part)) return;
        throw error;
      }
      throw new Error('Alert validation bypassed');
    };
    reject(() => Alert.prompt('No prompt', 'Unsupported'), 'prompts are unsupported');
    reject(() => Alert.alert('x'.repeat(4097)), 'Invalid alert string');
    reject(() => Alert.alert('Limit', 'x'.repeat(16385)), 'Invalid alert string');
    reject(() => Alert.alert('Limit', 'Buttons', Array(33).fill({text: 'Item'})), 'Too many alert buttons');
    reject(() => manager.alertWithArgs({buttons: [{0: 'OK'}, {0: 'Cancel'}]}, () => {}), 'Invalid alert button key');
    for (let i = 1; i <= 8; i++) {
      Alert.alert(`Notice ${i}`, 'Read the notice before continuing.', [
        {text: `Close ${i}`, onPress: () => record(String(i))},
      ]);
    }
    reject(() => Alert.alert('Extra'), 'Alert queue full');
    record('V');
  }
  return <View style={{flex: 1, backgroundColor: '#f3f6fc'}}>
    <Text style={{height: 72, padding: 18, fontSize: 22}}>{`A Alerts events=${events || '-'}`}</Text>
    {[
      ['Confirm', confirm],
      ['Queue', queue],
      ['Default', () => {
        record('N');
        Appearance.setColorScheme('dark');
        Alert.alert('Saved', 'The draft is up to date.');
        Appearance.setColorScheme('light');
      }],
      ['Background', () => record('!')],
      ['Choices', choices],
      ['Limits', limits],
    ].map(([label, action]) => <Pressable key={label} accessibilityRole="button" accessibilityLabel={label}
      onPress={action} style={{marginLeft: 24, marginTop: 12, height: 60, width: 180, backgroundColor: '#d5e5ff'}}>
      <Text style={{padding: 14, fontSize: 18}}>{label}</Text>
    </Pressable>)}
    <TextInput accessibilityLabel="Draft" submitBehavior="submit" onSubmitEditing={confirm}
      onChangeText={value => record(value === 'x' ? 'X' : value === 'xy' ? 'Y' : '?')}
      style={{width: 180, marginTop: 12, marginLeft: 24, height: 48, backgroundColor: '#ffffff'}} />
  </View>;
}
AppRegistry.registerComponent('Alerts', () => Alerts);
