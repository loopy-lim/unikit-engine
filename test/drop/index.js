import React, {useState} from 'react';
import {AppRegistry, Text, View} from 'react-native';
import DropView from 'react-native-drag-drop-ios';

function Drop() {
  const [events, setEvents] = useState('');
  const note = value => setEvents(old => old + value);
  const receive = ({nativeEvent: {items}}) => {
    const valid = items.length === 2 && items.every(item => item.type === 'public.file-url' && item.value.startsWith('file:///')) &&
      items[0].value.endsWith('/sample%20one.txt') && items[1].value.endsWith('/%ED%95%9C.txt');
    note(valid ? 'D' : '?');
  };
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{height: 80, fontSize: 22}}>Drop {events}</Text>
    <DropView key={events.startsWith('EOLEOLEODLEO') ? 'expanded' : 'initial'} mode="drop" scope="system" dropTypes={['public.file-url']} style={{width: 230, height: 160,
      backgroundColor: '#215085', transform: [{translateX: 60}, {translateY: 40}]}}
      onDragEnter={() => note('E')} onDragLeave={() => note('L')} onDrop={receive}
      onDragOver={({nativeEvent: {offsetX, offsetY}}) => note(offsetX === 55 && offsetY === 35 ? 'O' : '?')}>
      <View style={{height: 80, backgroundColor: '#24427c'}} />
    </DropView>
    <DropView mode="drop" scope="app" style={{width: 230, height: 100, backgroundColor: '#eadebf'}}
      onDragEnter={() => note('!')} onDrop={() => note('!')} />
  </View>;
}
AppRegistry.registerComponent('Drop', () => Drop);
