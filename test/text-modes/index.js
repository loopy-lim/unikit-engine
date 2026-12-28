import React, {useState} from 'react';
import {AppRegistry, Text, TextInput, View} from 'react-native';

const FIRST = 'hunter2';
const SECOND = 'ab😀';
const verdict = value => value === FIRST ? 'ok' : value === SECOND ? 'yes' : 'no';
const box = {position: 'absolute', padding: 10, backgroundColor: '#eeeeee', color: '#111111', fontSize: 28};

function useField() {
  const [text, setText] = useState('');
  const [selection, setSelection] = useState('0:0');
  const [counts, setCounts] = useState([0, 0, 0, 0]);
  const count = slot => () => setCounts(([enter, submit, blur, focus]) => {
    const next = [enter, submit, blur, focus];
    next[slot] += 1;
    return next;
  });
  return {
    text,
    selection,
    counts,
    shown: `${JSON.stringify(text)} ${selection} E${counts[0]} S${counts[1]} B${counts[2]}`,
    props: {
      value: text,
      onChangeText: setText,
      onKeyPress: ({nativeEvent: {key}}) => { if (key === 'Enter') count(0)(); },
      onSubmitEditing: count(1),
      onBlur: count(2),
      onFocus: count(3),
      onSelectionChange: ({nativeEvent: {selection}}) => setSelection(`${selection.start}:${selection.end}`),
    },
  };
}

function Modes() {
  const a = useField();
  const b = useField();
  const c = useField();
  const p = useField();
  const ref = React.useRef(null);
  const [rejected, setRejected] = useState(0);
  const [result, setResult] = useState('start');
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{fontSize: 20}}>{`Modes ready A=${a.shown} B=${b.shown} C=${c.shown} P${p.text.length}${verdict(p.text)} ${p.selection} Q${p.counts[2]} F${p.counts[3]} R${rejected} U${result} #`}</Text>
    <TextInput {...a.props} style={{...box, left: 40, top: 96, width: 100, height: 84}} multiline />
    <TextInput {...b.props} style={{...box, left: 160, top: 96, width: 200, height: 84}} multiline
      submitBehavior="blurAndSubmit" />
    <TextInput {...c.props} style={{...box, left: 380, top: 96, width: 200, height: 84}} multiline
      submitBehavior="submit" />
    <TextInput {...p.props} style={{...box, left: 40, top: 200, width: 300, height: 60}} secureTextEntry />
    <TextInput style={{...box, left: 360, top: 200, width: 300, height: 60}} value={'•'.repeat(7)}
      pointerEvents="none" />
    <TextInput style={{...box, left: 40, top: 280, width: 300, height: 60}} value={'•'.repeat(4)}
      pointerEvents="none" />
    <TextInput value="fix" onChangeText={s => setRejected(s.length)}
      style={{...box, left: 40, top: 370, width: 240, height: 60}} />
    <TextInput ref={ref} defaultValue="a😀b" submitBehavior="submit"
      onChangeText={s => setResult(s === 'axb' ? 'replace' : s === 'axby' ? 'append' : s === 'z' ? 'cleared' : 'wrong')}
      onSubmitEditing={() => result === 'start' ? ref.current.setSelection(1, 3) : ref.current.clear()}
      style={{...box, left: 320, top: 370, width: 240, height: 60}} />
  </View>;
}
AppRegistry.registerComponent('TextModes', () => Modes);
