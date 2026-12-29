import React, {useRef, useState} from 'react';
import {AppRegistry, Image, Pressable, ScrollView, Text, TextInput, View} from 'react-native';

function Counter() {
  const [count, setCount] = useState(0);
  const [width, setWidth] = useState(0);
  const [offset, setOffset] = useState(0);
  const [value, setValue] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [submitted, setSubmitted] = useState('');
  const scroll = useRef(null);
  const pointer = useRef([]);
  const button = useRef(null);
  return <View style={{flex: 1, padding: 20, backgroundColor: '#f1f2f3'}} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
    <Pressable ref={button} style={{width: 220, height: 80, backgroundColor: count ? '#2350ba' : '#167353'}}
      onPointerDown={({nativeEvent: e}) => {
        pointer.current.push(e.pointerType, e.offsetX, e.offsetY);
        button.current.setPointerCapture(e.pointerId);
      }}
      onPointerUp={({nativeEvent: e}) => pointer.current.push(button.current.hasPointerCapture(e.pointerId))}
      onLostPointerCapture={() => pointer.current.push('released')}
      onPress={() => { setCount(n => n + 1); scroll.current.scrollTo({y: 120, animated: false}); }}>
      <Text style={{color: 'white', fontSize: 18}}>{`Count ${count} width ${width}`}</Text>
    </Pressable>
    <ScrollView ref={scroll} style={{height: 100, width: 200, flexGrow: 0, flexShrink: 0}}
      onScroll={e => setOffset(e.nativeEvent.contentOffset.y)} scrollEventThrottle={16}>
      <View style={{height: 120, backgroundColor: '#992233'}} />
      <View style={{height: 160, backgroundColor: '#227755'}} />
    </ScrollView>
    <Text>{`Offset ${offset}`}</Text>
    <Image source={require('./sample.png')} style={{width: 32, height: 32}} />
    <TextInput style={{width: 240, height: 44, backgroundColor: value === '한글🚆' ? '#fac856' : '#ffffff'}} value={value} onChangeText={setValue}
      onSubmitEditing={e => setSubmitted(e.nativeEvent.text)} />
    <Text>{`Typed ${value}`}</Text>
    <Image style={{width: 16, height: 16}} source={{uri: globalThis.imageURL, headers: {'X-Clay': 'yes'}}}
      onLoad={() => setLoaded(true)} onError={() => { throw new Error('remote image failed'); }} />
    {loaded && <Text>Downloaded</Text>}
    {submitted !== '' && <Text>{`Submitted ${submitted}`}</Text>}
    {count > 0 && <Text>{'</script> 한글 😄 ' + pointer.current.join(':')}</Text>}
  </View>;
}
AppRegistry.registerComponent('Counter', () => Counter);
