import React, {useRef, useState} from 'react';
import {ActionSheetIOS, Alert, AppRegistry, Pressable, Share, Text, View} from 'react-native';

const TITLE = 'Message options';
const MESSAGE = 'Choose what to do with this message.';
const CANCEL_RULES = [
  {options: ['Reset', 'Apply']},
  {options: ['Reset', 'Apply', 'Close'], cancelButtonIndex: 2, disabledButtonIndices: [2], userInterfaceStyle: 'dark'},
  {options: ['Reset', 'Apply', 'Close'], cancelButtonIndex: 2, destructiveButtonIndex: 2},
];

function Sheets() {
  const [events, setEvents] = useState('');
  const rule = useRef(0);
  const record = part => setEvents(old => old + part);
  const show = options => ActionSheetIOS.showActionSheetWithOptions(options,
    index => record(typeof index === 'number' ? `:${index}` : '?'));
  const unexpected = () => record('!');
  function queue() {
    record('Q');
    show({title: TITLE, message: MESSAGE, options: ['Sheet one', 'Sheet two', 'Sheet three']});
    Alert.alert(TITLE, MESSAGE, [
      {text: 'First', onPress: () => record('a')},
      {text: 'Second', onPress: () => record('b')},
      {text: 'Keep', isPreferred: true, onPress: () => record('c')},
    ]);
    show({title: 'Last sheet', options: ['Again', 'Stop'], cancelButtonIndex: 1});
  }
  function timer() {
    record('D');
    show({title: 'Self closing', options: ['Later', 'Never'], cancelButtonIndex: 0});
    Alert.alert('After dismissal', undefined, [{text: 'Finish', onPress: () => record('f')}]);
    show({options: ['Next sheet']});
    setTimeout(() => {
      ActionSheetIOS.dismissActionSheet();
      ActionSheetIOS.dismissActionSheet();
    }, 1500);
    setTimeout(() => {
      ActionSheetIOS.dismissActionSheet();
      record('d');
    }, 2700);
  }
  function invalid() {
    const reject = invoke => {
      try {
        invoke();
      } catch (error) {
        record('x');
        return;
      }
      throw new Error('Sheet validation bypassed');
    };
    reject(() => show({options: ['Reset', 'Apply'], cancelButtonIndex: 4}));
    reject(() => show({options: ['Reset', 'Apply'], disabledButtonIndices: [0, 1]}));
    reject(() => show({options: ['Reset'], destructiveButtonIndex: 0.5}));
    reject(() => show({options: ['Reset'], disabledButtonIndices: [-1]}));
    reject(() => show({options: Array(33).fill('Item')}));
    reject(() => show({options: ['']}));
    record('I');
  }
  function limit() {
    const reentrant = ['placeholder'];
    let nested = 0;
    Object.defineProperty(reentrant, 0, {get() {
      for (let i = 0; i < 8; ++i) {
        ActionSheetIOS.showActionSheetWithOptions({options: ['Retire']}, unexpected);
        nested++;
      }
      return 'Overflow';
    }});
    try {
      show({options: reentrant});
      return unexpected();
    } catch (error) {
      if (nested !== 8 || !error.message.includes('queue full')) return unexpected();
    }
    for (let i = 0; i < 8; ++i) ActionSheetIOS.dismissActionSheet();
    const options = Array.from({length: 32}, (_, i) => `Action ${i}`);
    show({options, disabledButtonIndices: options.slice(0, 31).map((_, i) => i), cancelButtonIndex: 0});
    record('G');
  }
  async function share() {
    const message = 'shareMarker7';
    function rejected(e) {
      record(typeof e.code === 'number' && typeof e.domain === 'string' && typeof e.message === 'string' &&
        !JSON.stringify(e).includes(message) ? 'r' : '!');
    }
    ActionSheetIOS.dismissActionSheet();
    ActionSheetIOS.showShareActionSheetWithOptions({message}, rejected, unexpected);
    await Share.share({message}).then(unexpected, rejected);
  }
  return <View style={{flex: 1, backgroundColor: '#f3f6fc'}}>
    <Text style={{height: 72, padding: 18, fontSize: 22}}>{`A Sheets events=${events || '-'}`}</Text>
    {[
      ['Basic', () => {
        record('B');
        show({title: TITLE, message: MESSAGE, options: ['Reply', 'Delete', 'Cancel', 'Forward', 'Archive', 'Move', 'Mute'],
          cancelButtonIndex: 2, destructiveButtonIndex: [1, 4], disabledButtonIndices: [0, 6]});
      }],
      ['Rules', () => {
        record('E');
        show({title: 'Cancel rule', ...CANCEL_RULES[rule.current++ % CANCEL_RULES.length]});
      }],
      ['Queue', queue],
      ['Timer', timer],
      ['Long', () => {
        record('L');
        show({title: 'Many options', message: 'Only some options fit.', cancelButtonIndex: 0,
          options: Array.from({length: 24}, (_, i) => `Option ${i + 1}`), destructiveButtonIndex: [21, 22]});
      }],
      ['Invalid', invalid],
      ['Limit', limit],
      ['Share', share],
    ].map(([label, action]) => <Pressable key={label} accessibilityRole="button" accessibilityLabel={label}
      onPress={action} style={{marginLeft: 24, marginTop: 10, height: 52, width: 180, backgroundColor: '#d5e5ff'}}>
      <Text style={{padding: 14, fontSize: 18}}>{label}</Text>
    </Pressable>)}
  </View>;
}
AppRegistry.registerComponent('Sheets', () => Sheets);
