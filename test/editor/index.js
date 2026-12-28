import React, {useRef, useState} from 'react';
import {AppRegistry, Text, TextInput, View} from 'react-native';

const mark = key => key === 'Backspace' ? 'B' : key === 'Enter' ? 'E' : key;

function Editor() {
  const [value, setValue] = useState('a😀b');
  const [selection, setSelection] = useState('-');
  const [submitted, setSubmitted] = useState(false);
  const [offset, setOffset] = useState('-');
  const [keys, setKeys] = useState('');
  const [ime, setIme] = useState(0);
  const [protectedLength, setProtectedLength] = useState(0);
  const command = useRef(null);
  const [override, setOverride] = useState('seed');
  const [imperative, setImperative] = useState(false);
  const [commits, setCommits] = useState(0);
  const change = () => setCommits(n => n + 1);
  const note = token => setKeys(k => k + token);
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{fontSize: 24}}>{`Editor [${value}] ${selection} ${submitted ? 'done' : 'editing'} long=${offset} n=${ime} k=${keys}# protected=${protectedLength} override=${override} clear=${+imperative} commits=${commits}`}</Text>
    <TextInput style={{position: 'absolute', left: 40, top: 100, width: 400, height: 60,
      padding: 10, backgroundColor: '#eeeeee', color: '#111111', fontSize: 28}}
      value={value} onChangeText={text => { note(','); setValue(text); }} maxLength={10}
      onKeyPress={({nativeEvent: {key}}) => note(`${mark(key)}${value.length}`)}
      onSelectionChange={({nativeEvent: {selection: s}}) => setSelection(`${s.start}:${s.end}`)}
      onSubmitEditing={() => { note('!'); setSubmitted(true); }} />
    <TextInput style={{position: 'absolute', left: 40, top: 220, width: 120, height: 60,
      padding: 10, backgroundColor: '#eeeeee', color: '#111111', fontSize: 28}}
      defaultValue="abcdefghijklmnopqrstuv" onKeyPress={() => setIme(n => n + 1)}
      onSelectionChange={({nativeEvent: {selection: s}}) => setOffset(s.start)} />
    <TextInput secureTextEntry onChangeText={s => setProtectedLength(s.length)}
      style={{position: 'absolute', left: 40, top: 340, width: 240, height: 60, fontSize: 28}} />
    <TextInput editable={false} defaultValue="•••"
      style={{position: 'absolute', left: 320, top: 340, width: 240, height: 60, fontSize: 28}} />
    <TextInput value={override} onChangeText={change} style={{position: 'absolute', left: 40, top: 440, width: 240, height: 60, fontSize: 28}} />
    <TextInput ref={command} defaultValue="seed" onChangeText={change} style={{position: 'absolute', left: 320, top: 440, width: 240, height: 60, fontSize: 28}} />
    <View onPointerEnter={() => setOverride('next')} style={{position: 'absolute', left: 40, top: 520, width: 240, height: 50, backgroundColor: '#dbeafe'}} />
    <View onPointerEnter={() => { command.current.clear(); setImperative(true); }} style={{position: 'absolute', left: 320, top: 520, width: 240, height: 50, backgroundColor: '#dcfce7'}} />
  </View>;
}
AppRegistry.registerComponent('Editor', () => Editor);
