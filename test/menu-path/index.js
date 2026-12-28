import React, {useLayoutEffect, useState} from 'react';
import {AppRegistry, Modal, Pressable, Text, View} from 'react-native';
import ContextMenu from 'react-native-context-menu-view';

const files = Array.from({length: 114}, (_, i) => ({title: `File ${i}`}));
const folders = [{title: 'Recent', actions: [{title: 'Documents', actions: files}]}];
const actions = [
  {title: 'Rename'},
  {title: 'Move to', actions: [
    {title: 'Locked', disabled: true},
    {title: 'Projects', actions: [{title: 'Alpha'}, {title: 'Beta'}, {title: 'Gamma'}]},
    {title: 'Archive', destructive: true},
  ]},
  {title: 'Read only', disabled: true, actions: [{title: 'Not available'}]},
  {title: 'Inspect', actions: []},
  {title: 'Files', actions: folders},
];
const invalid = [
  [...actions, {title: 'Overflow'}],
  [{title: 'Too deep', actions: [{title: 'Nested', actions: folders}]}],
  [{title: 'Bad label', actions: [{title: 'x'.repeat(4097)}]}],
];

function MenuPath() {
  const [answer, setAnswer] = useState({hits: 0, result: '-'});
  const [cancel, setCancel] = useState(0);
  const [phase, setPhase] = useState('ready');
  const [modal, setModal] = useState(false);
  const [background, setBackground] = useState(0);
  useLayoutEffect(() => {
    if (phase !== 'reflow' && phase !== 'replace') return;
    console.log(`Menu blocked ${phase}`);
    const end = performance.now() + 850;
    while (performance.now() < end) {}
    console.log(`Menu released ${phase}`);
  }, [phase]);
  function press({nativeEvent: {index, indexPath, name}}) {
    const result = `${index}:${indexPath.join('.')}:${name}`;
    setAnswer(old => ({hits: old.hits + 1, result}));
  }
  const row = {height: 70, padding: 16, backgroundColor: '#e5ecf5'};
  const menu = (label, choices, style) => <ContextMenu style={style} actions={choices} onPress={press} onCancel={() => setCancel(n => n + 1)}>
    <Pressable role="button" onPress={() => setBackground(n => n + 1)} style={row}>
      <Text style={{fontSize: 17, color: '#13243c'}}>{label}</Text>
    </Pressable>
  </ContextMenu>;
  const leaf = phase === 'replace' ? 'Latest' : 'New';
  const current = phase === 'ready' || phase === 'armed' ? actions : actions.map((a, index) => index === 1 ?
    {...a, actions: [{title: 'Locked', disabled: true}, {title: 'Projects', actions: [{title: leaf}]}]} : a);
  return <View style={{backgroundColor: '#fff', flex: 1}}>
    <Text style={{fontSize: 18, height: 80, color: '#13243c'}}>
      {`A MenuPath ${answer.result} hits=${answer.hits} cancel=${cancel} ${phase} modal=${+modal} bg=${background}`}
    </Text>
    {menu('Message actions', current, {width: phase === 'reflow' ? 760 : 800})}
    <Pressable role="button" style={row} onPress={() => {
      setPhase('armed');
      setTimeout(() => setPhase('updated'), 1500);
    }}><Text>Update actions</Text></Pressable>
    <Pressable role="button" style={row} onPress={() => setModal(true)}><Text>Show dialog</Text></Pressable>
    {invalid.map((choices, i) => <View key={i}>{menu(`Unsupported menu ${i}`, choices)}</View>)}
    <Pressable role="button" style={row} onPress={() => {
      setTimeout(() => setPhase(phase === 'updated' ? 'reflow' : 'replace'), 1000);
    }}><Text>Queue update</Text></Pressable>
    <Modal visible={modal} onRequestClose={() => setModal(false)}>
      <View style={{flex: 1, backgroundColor: '#fff', paddingTop: 80}}>
        {menu('Dialog actions', [{title: 'Destination', actions: [{title: '서울'}, {title: 'Busan'}]}])}
      </View>
    </Modal>
  </View>;
}
AppRegistry.registerComponent('MenuPath', () => MenuPath);
