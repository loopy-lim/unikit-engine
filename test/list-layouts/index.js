import React, {useRef, useState} from 'react';
import {AppRegistry, FlatList, Pressable, SectionList, Text, View} from 'react-native';
import {FlashList} from '@shopify/flash-list';

const data = Array.from({length: 12000}, (_, i) => i);
const sections = Array.from({length: 100}, (_, i) => ({key: String(i), data: data.slice(i*9, i*9+9)}));
const colors = ['#eeddcc', '#ddeeff', '#88ddcc', '#bb99aa'];
const keyExtractor = item => String(item);
const modes = ['Sections', 'Grid', 'FlashGrid', 'Masonry', 'Balanced', 'Spans', 'Inverted'];

function Layouts() {
  const [mode, setMode] = useState('Sections');
  const [result, setResult] = useState('ready');
  const ref = useRef(null);
  const y = useRef(0);
  const hits = useRef(0);
  const sectionList = mode === 'Sections' || mode === 'Inverted';
  const masonry = ['Masonry', 'Balanced', 'Spans'].includes(mode);
  const span = item => mode === 'Spans' && item % 9 === 0 ? 2 : 1;
  function change() {
    setMode(modes[(modes.indexOf(mode)+1) % modes.length]);
    setResult('ready');
    y.current = 0;
    hits.current = 0;
  }
  function jump() {
    if (sectionList) ref.current.getScrollResponder().scrollTo({y: mode === 'Inverted' ? 552 : 456, animated: false});
    else if (masonry) ref.current.scrollToOffset({offset: 576, animated: false});
    else ref.current.scrollToIndex({index: mode === 'Grid' ? 2000 : 6000, animated: false});
  }
  const cell = (key, color, height = 48) => <Pressable onPress={() => setResult(`${key} y=${y.current} hit=${++hits.current}`)}
    style={{width: masonry ? '100%' : sectionList ? 720 : 240, backgroundColor: color}}>
    <Text style={{fontSize: 20, height}}>{key}</Text>
  </Pressable>;
  const props = {ref, keyExtractor, renderItem: ({item}) => cell(`R${item}`, colors[item%4],
    masonry ? [40, 64, 56, 32][item%4] : 48),
    onScroll: e => {y.current = e.nativeEvent.contentOffset.y;}, scrollEventThrottle: 16};
  const Grid = mode === 'Grid' ? FlatList : FlashList;
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{height: 40, fontSize: 20}}>{`A Layouts ${mode} ${result}`}</Text>
    <View style={{height: 60, flexDirection: 'row'}}>
      <Pressable style={{width: 200, height: 60}} onPress={change}><Text>Switch</Text></Pressable>
      <Pressable style={{width: 200, height: 60}} onPress={jump}><Text>Jump</Text></Pressable>
    </View>
    <View style={{height: 480, width: 720}}>
      {sectionList ? <SectionList {...props} sections={sections} inverted={mode === 'Inverted'} stickySectionHeadersEnabled
        renderSectionHeader={({section}) => cell(`H${section.key}`, Number(section.key)%2 ? '#ee7722' : '#339966')} /> :
        <Grid key={mode} {...props} data={data} numColumns={3}
          {...(mode === 'Grid' ? {getItemLayout: (_, index) => ({length: 48, offset: 48*index, index})} : {})}
          {...(masonry ? {masonry: true, optimizeItemArrangement: mode !== 'Masonry',
            overrideItemLayout: (layout, item) => { layout.span = span(item); }} : {})} />}
    </View>
  </View>;
}
AppRegistry.registerComponent('Layouts', () => Layouts);
