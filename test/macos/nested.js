import React, {useEffect, useState} from 'react';
import {AppRegistry, Image, Pressable, requireNativeComponent, ScrollView, Text, TextInput, useWindowDimensions, View} from 'react-native';

const uri = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4zwAE/wEHAAH/4iOeWQAAAABJRU5ErkJggg==';

const Svg = requireNativeComponent('RNSVGSvgView');
const Circle = requireNativeComponent('RNSVGCircle');

function Nested() {
  const {width} = useWindowDimensions();
  const [count, setCount] = useState(0);
  const [scroll, setScroll] = useState(0);
  const [text, setText] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [size, setSize] = useState('');
  useEffect(() => {
    Image.getSize(uri).then(({width, height}) => setSize(`${width}x${height}`));
  }, []);
  return <View style={{flex: 1, padding: 20}}>
    <Pressable onPress={() => setCount(n => n + 1)} style={{height: 80, padding: 10,
      backgroundColor: count % 2 ? '#007f61' : '#23486b'}}>
      <Text style={{fontSize: 24, color: 'white'}}>{width}: <Text style={{fontWeight: 'bold'}}>{count}</Text></Text>
    </Pressable>
    <Text style={{height: 20}}>Offset {scroll}</Text>
    <ScrollView onScroll={event => setScroll(event.nativeEvent.contentOffset.y)}>
      <View style={{height: 150, backgroundColor: '#23486b'}} />
      <Pressable onPress={() => setCount(n => n + 1)} style={{height: 120, backgroundColor: '#007f61'}} />
    </ScrollView>
    {count % 2 === 1 && <Svg style={{position: 'absolute', width: 16, height: 16, left: 2, top: 2}}>
      <Circle cx={8} cy={8} r={4} />
    </Svg>}
    <View style={{position: 'absolute', top: 124, left: 200}}>
      <Image source={{uri: count === 3 ? 'file:///assets/../app.bundle.js' : uri}}
        onLoad={() => setLoaded(true)} onError={() => setLoaded(false)} style={{width: 40, height: 20}} />
      <Text>{loaded ? size : 'No image'}</Text>
      <TextInput style={{width: 144, height: 30}} placeholder="Destination" value={text}
        onChangeText={value => setText(value.toUpperCase())} onSubmitEditing={e => setSubmitted(e.nativeEvent.text)} />
      <Text>Submitted {submitted}</Text>
    </View>
  </View>;
}
AppRegistry.registerComponent('Nested', () => Nested);
