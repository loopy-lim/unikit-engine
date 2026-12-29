import React, {useRef, useState} from 'react';
import {Animated, AppRegistry, Image, Pressable, Text, TextInput, TurboModuleRegistry, View} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import Reanimated, {useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {isUIRuntime, scheduleOnRN} from 'react-native-worklets';

const info = globalThis.__unikitNative.invokeTyped('runtimeInfo', {});
if (!globalThis.HermesInternal || !globalThis.nativeFabricUIManager || info.os !== 'linux') {
  throw new Error('Expected Linux RN Fabric on Hermes with Rustra');
}

const storage = TurboModuleRegistry.getEnforcing('RNCAsyncStorage');
const clipboard = TurboModuleRegistry.getEnforcing('Clipboard');
function finished() { console.log('WORKLET_FINISHED'); }
function Counter() {
  const [count, setCount] = useState(0);
  const [text, setText] = useState('');
  const [offset, setOffset] = useState(0);
  const opacity = useRef(new Animated.Value(1)).current;
  const list = useRef(null);
  const left = useSharedValue(120);
  const marker = useAnimatedStyle(() => ({left: left.value}));
  const scroll = useAnimatedScrollHandler(event => {
    if (isUIRuntime()) scheduleOnRN(setOffset, event.contentOffset.y);
  });
  React.useEffect(() => {
    const {uri} = Image.resolveAssetSource(require('./sample.png'));
    Image.getSize(uri).then(({width, height}) => console.log(`SIZE=${width}x${height}`));
    clipboard.setString('한글👍🏽');
    if (globalThis.__unikitNative.invokeTyped('clipboardRead', {}).text !== '한글👍🏽') throw new Error('Clipboard round trip');
    Clipboard.setString('c');
    Clipboard.getString().then(value => console.log('RNC=' + value));
    clipboard.getString().then(value => console.log('CLIP=' + value));
    storage.multiGet(['count'], (error, entries) => {
      if (error) throw new Error('Storage read failed');
      if (entries[0][1]) setCount(Number(entries[0][1]));
    });
    const xhr = new XMLHttpRequest();
    xhr.open('GET', 'http://127.0.0.1:TEST_PORT/probe');
    xhr.onload = () => console.log('XHR=' + xhr.responseText);
    xhr.send();
    const controller = new AbortController();
    fetch('http://127.0.0.1:TEST_PORT/probe', {signal: controller.signal})
      .then(response => response.text()).then(value => console.log('FETCH=' + value), error => console.log('FETCH_ERROR=' + error));
  }, []);
  function press() {
    left.value = withTiming(360, {duration: 600}, done => {
      if (done && isUIRuntime()) scheduleOnRN(finished);
    });
    setCount(n => n + 1);
    storage.multiSet([['count', String(count + 1)]], error => {
      if (error) throw new Error('Storage write failed');
      console.log('SAVED');
    });
    Animated.timing(opacity, {toValue: 0.25, duration: 300, useNativeDriver: true}).start();
  }
  return <View style={{flex: 1, backgroundColor: '#112233'}}>
    <Pressable onPress={press} style={{width: '50%', height: 100, backgroundColor: count ? '#00aa55' : '#cc2244'}}>
      <Text style={{color: 'white', fontSize: 20}}>Hermes {info.arch} {count}</Text>
    </Pressable>
    <Pressable style={{position: 'absolute', left: '50%', width: '20%', height: 100}}
      onPress={() => list.current.scrollToEnd({animated: true})} />
    <Pressable style={{position: 'absolute', left: '70%', width: '30%', height: 100}}
      onPress={() => list.current.scrollTo({y: 0, animated: false})} />
    <TextInput secureTextEntry defaultValue="secret-token" style={{position: 'absolute', left: 660, top: 15, width: 60, height: 50}} />
    <Image source={require('./sample.png')} style={{position: 'absolute', top: 20, right: 20, width: 40, height: 40}}
      onLoad={() => console.log('IMAGE_READY')} onError={() => console.log('IMAGE_FAILED')} />
    <TextInput style={{height: 60, backgroundColor: text === 'abc' ? '#44bbcc' : text === '한글' ? '#008877' : 'white'}}
      value={text} onChangeText={value => { console.log('TYPED=' + value); setText(value); }} />
    <Text style={{color: 'white'}}>Typed {text}</Text>
    <Animated.View style={{width: 60, height: 40, opacity, backgroundColor: '#ffffff'}} />
    <Reanimated.View style={[{position: 'absolute', top: 180, width: 40, height: 30, backgroundColor: '#ed7a36'}, marker]} />
    <TextInput style={{position: 'absolute', top: 180, left: 500, width: 120, height: 40}} value="abc"
      selection={{start: 1, end: 1}} onKeyPress={e => console.log('KEY=' + e.nativeEvent.key)}
      onChangeText={value => console.log('EDIT=' + value)} />
    <View style={{position: 'absolute', top: 180, left: 700, width: 40, height: 50, overflow: 'hidden'}}>
      <Image source={require('./stripe.png')} resizeMode="stretch"
        style={{position: 'absolute', top: -50, width: 40, height: 100}} />
    </View>
    <Text style={{color: 'white'}}>Scroll {offset}</Text>
    <Reanimated.ScrollView ref={list} scrollEventThrottle={16} onScroll={scroll}>
      <View style={{height: 60, backgroundColor: '#ffcc00'}} />
      <View style={{height: 1200, backgroundColor: '#2255aa'}} />
      <View style={{height: 100, backgroundColor: '#339955'}} />
    </Reanimated.ScrollView>
  </View>;
}
AppRegistry.registerComponent('Counter', () => Counter);
