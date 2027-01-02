import React, {useRef, useState} from 'react';
import {Animated, AppRegistry, Image, Pressable, ScrollView, Text, TextInput, TurboModuleRegistry, View} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import Reanimated, {useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {isUIRuntime, scheduleOnRN} from 'react-native-worklets';

const info = globalThis.__unikitNative.invokeTyped('runtimeInfo', {});
if (!globalThis.HermesInternal || !globalThis.nativeFabricUIManager || info.os !== 'linux') {
  throw new Error('Expected Linux RN Fabric on Hermes with Rustra');
}

const rate = new Intl.NumberFormat('en-US', {minimumFractionDigits: 2}).format(12345.5);
const exact = new Intl.NumberFormat('en-US');
for (const value of ['9007199254740993', BigInt('9007199254740993')]) {
  if (exact.format(value) !== '9,007,199,254,740,993' ||
      exact.formatToParts(value).map(part => part.value).join('') !== '9,007,199,254,740,993') {
    throw new Error('Lost precision formatting an exact integer');
  }
}
const date = new Intl.DateTimeFormat('en-US', {timeZone: 'UTC', year: 'numeric'}).format(0);
const euros = new Intl.NumberFormat('de-DE', {style: 'currency', currency: 'EUR'});
const parts = euros.formatToParts(12345.5);
if (rate !== '12,345.50' || date !== '1970' || !euros.format(12345.5).startsWith('12.345,50') ||
    parts.map(part => part.value).join('') !== euros.format(12345.5) || !parts.some(part => part.type === 'currency' && part.value === '€') ||
    (0.125).toLocaleString('en-US', {style: 'percent'}) !== '13%') throw new Error(`Unexpected Intl output: ${rate} ${date} ${JSON.stringify(parts)}`);

const remote = 'http://127.0.0.1:TEST_PORT/image.png';
const https = 'TEST_HTTPS';
function RemoteImages() {
  React.useEffect(() => {
    Image.getSize(remote).then(({width, height}) => console.log(`REMOTE_SIZE=${width}x${height}`));
  }, []);
  return <View style={{position: 'absolute', left: 580, top: 260}}>
    <Image source={{uri: remote}} style={{width: 40, height: 40}}
      onLoad={() => Image.getSize(remote).then(({width}) => console.log('CACHED_WIDTH=' + width))}
      onLoadEnd={() => console.log('REMOTE_END')} />
    <Image source={{uri: remote + '?invalid'}} style={{width: 40, height: 40}}
      onError={() => console.log('REMOTE_ERROR')} onLoadEnd={() => console.log('ERROR_END')} />
    {https ? <Image source={{uri: https}} style={{width: 96, height: 96}}
      onLoad={({nativeEvent: {source}}) => console.log(`HTTPS=${source.width}x${source.height}`)} /> : null}
    <Image source={{uri: remote.replace('/image.png', '/image-request'), method: 'POST',
      headers: {'X-Image-Token': 'ok'}, body: 'payload'}}
      onLoad={() => console.log('POST_IMAGE=loaded')}
      style={{position: 'absolute', left: 140, top: 0, width: 40, height: 40}} />
    <Image defaultSource={{uri: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg+M8AAAICAQB7CYF4AAAAAElFTkSuQmCC'}}
      source={{uri: remote + '?invalid'}}
      style={{position: 'absolute', left: 140, top: 45, width: 40, height: 40}} />
  </View>;
}
const storage = TurboModuleRegistry.getEnforcing('RNCAsyncStorage');
const clipboard = TurboModuleRegistry.getEnforcing('Clipboard');
function finished() { console.log('WORKLET_FINISHED'); }
function Counter() {
  const [count, setCount] = useState(0);
  const [text, setText] = useState('');
  const [formatted, setFormatted] = useState('');
  const [offset, setOffset] = useState(0);
  const [innerHeight, setInnerHeight] = useState(90);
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
    <TextInput style={{position: 'absolute', top: 180, left: 625, width: 70, height: 40,
      backgroundColor: formatted === '🟢a' ? '#357a46' : 'white'}} value={formatted}
      onChangeText={value => { console.log('FORMATTED=' + value); setFormatted(value === 'a' ? '🟢a' : value); }} />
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
    <ScrollView style={{position: 'absolute', top: 460, left: 640, width: 100, height: 100}}
      onScroll={e => {
        console.log('OUTER=' + e.nativeEvent.contentOffset.y);
        setInnerHeight(82);
      }}>
      <ScrollView style={{height: 80, flexGrow: 0}} onScroll={e => console.log('INNER=' + e.nativeEvent.contentOffset.y)}>
        <View style={{height: innerHeight, backgroundColor: '#996633'}} />
      </ScrollView>
      <View style={{height: 120, backgroundColor: '#338855'}} />
    </ScrollView>
    <Image source={{uri: 'data:image/gif;base64,R0lGODlhAgACAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAAAAAACwAAAAAAgACAAACAoRRACH5BAAAAAAALAAAAAACAAIAgAAA/wAAAAIChFEAOw=='}}
      style={{position: 'absolute', left: 420, top: 260, width: 40, height: 40}} />
    {count > 0 && <RemoteImages />}
    {count > 1 && <Image source={{uri: remote + '?pending'}} style={{position: 'absolute', width: 16, height: 16}} />}
  </View>;
}
AppRegistry.registerComponent('Counter', () => Counter);
