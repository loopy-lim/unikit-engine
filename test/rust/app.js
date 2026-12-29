import React, {createContext, useContext, useEffect, useRef, useState} from 'react';
import {Alert, AppRegistry, DevMenu, DevSettings, FlatList, Image, Modal, Pressable, SafeAreaView, ScrollView, Switch, Text, View, useWindowDimensions} from 'react-native';

if (!globalThis.beforeEntry) throw new Error('Missing Metro prelude');
require('./prelude');
DevMenu.show();
DevSettings.addMenuItem('Disabled in production', () => { throw new Error('Unexpected development action'); });
DevSettings.reload();
const Label = createContext('Outside provider');
const image = require('./sample.png');
function Ask() {
  return <Text>{useContext(Label)}</Text>;
}

const rows = Array.from({length: 48}, (_, i) => String(i));
function List() {
  const list = useRef(null);
  const [offset, setOffset] = useState(0);
  return <>
    <Text>List: {offset}</Text>
    <FlatList ref={list} data={rows} style={{height: 100, flexGrow: 0}}
      getItemLayout={(_, index) => ({length: 50, offset: 50 * index, index})}
      renderItem={({item}) => <Text style={{height: 50}}>{item}</Text>}
      onLayout={() => list.current.scrollToIndex({index: 16, animated: false})}
      onScroll={() => setOffset(list.current.getNativeScrollRef().scrollTop)} />
  </>;
}

function Scroller() {
  const scroll = useRef(null);
  const [y, setY] = useState(0);
  const [done, setDone] = useState(false);
  function move(event) {
    const {contentOffset, contentSize, layoutMeasurement} = event.nativeEvent;
    const native = scroll.current.getNativeScrollRef();
    if (native.scrollTop !== contentOffset.y || native.scrollHeight !== contentSize.height ||
        layoutMeasurement.height !== 60) throw new Error('Scroll event and DOM metrics diverged');
    setY(contentOffset.y);
  }
  return <>
    <Text>Scroll: {y}{done ? ' clicked' : ''}</Text>
    <ScrollView testID="scroll" ref={scroll} onScroll={move} scrollEventThrottle={1}
      style={{height: 60, width: 120, flexGrow: 0}}>
      <Pressable testID="jump" style={{height: 60}} onPress={() => scroll.current.scrollTo({y: 90, animated: false})} />
      <View style={{height: 60}} />
      <Pressable testID="end" style={{height: 60}} onPress={() => scroll.current.scrollToEnd({animated: true})} />
      <Pressable testID="last" style={{height: 60}} onPress={() => setDone(true)} />
    </ScrollView>
    {done && <List />}
  </>;
}

function Remote() {
  const [ready, setReady] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const one = globalThis.imageOrigin + '/one';
  const two = globalThis.imageOrigin + '/two';
  useEffect(() => {
    async function check() {
      await Image.prefetch(one);
      const cache = await Image.queryCache([one, two]);
      const size = await Image.getSizeWithHeaders(two, {'X-Probe': 'yes'});
      setReady(cache[one] === 'disk' && !cache[two] && size.width === 1 && size.height === 1);
    }
    check();
  }, [one, two]);
  return <>
    <Image source={{uri: two, headers: {'X-Probe': 'yes'}}} style={{width: 4, height: 4}}
      onLoad={({nativeEvent: {source}}) => setLoaded(source.uri === two && source.width === 1)} />
    {loaded && ready && <Text>Remote ready</Text>}
  </>;
}

function Counter() {
  const [count, setCount] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [measured, setMeasured] = useState(false);
  useEffect(() => {
    Image.getSize(Image.resolveAssetSource(image).uri).then(({width, height}) => setMeasured(width === 1 && height === 1));
  }, []);
  const [visible, setVisible] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [answer, setAnswer] = useState('');
  const {width} = useWindowDimensions();
  const ask = () => Alert.alert('Confirm', 'Update the counter?', [
    {text: 'Cancel'}, {text: 'Confirm update', onPress: () => setConfirmed(true)},
  ]);
  return (
    <SafeAreaView style={{flex: 1, padding: 20, backgroundColor: '#eef0ff'}}>
      <Text>Width: {width}</Text>
      {globalThis.imageOrigin && <Remote />}
      <Image source={image} style={{width: 10, height: 10}} onLoad={event => setLoaded(event.nativeEvent.source.width === 1)} />
      {loaded && measured && <Text>Image ready</Text>}
      <Pressable testID="increase" style={{width: 160, padding: 12, backgroundColor: '#005599'}} onPress={() => setCount(n => n + 1)}>
        <Text style={{color: 'white'}}>서울 {count}</Text>
      </Pressable>
      <Switch testID="toggle" value={visible} onValueChange={setVisible} />
      <Scroller />
      <Label.Provider value="Ask from provider">
        <Modal testID="popup" visible={visible} onShow={() => console.log('MODAL_SHOWN')} onRequestClose={() => setVisible(false)}>
          <Pressable testID="ask" style={{padding: 16}} onPress={ask}><Ask /></Pressable>
          {confirmed && <Pressable testID="prompt" style={{height: 52}} onPress={() => Alert.prompt('Name', '', setAnswer)}>
            <Text>Confirmed: {answer}</Text>
          </Pressable>}
        </Modal>
      </Label.Provider>
    </SafeAreaView>
  );
}

AppRegistry.registerComponent('Counter', () => Counter);
