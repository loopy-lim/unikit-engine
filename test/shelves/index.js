import React, {useCallback, useRef, useState} from 'react';
import {AppRegistry, FlatList, Pressable, Text, View} from 'react-native';
import {FlashList} from '@shopify/flash-list';

const data = Array.from({length: 10000}, (_, i) => i);
const rows = data.slice(0, 1000);
const colors = ['#bcddcc', '#dfccaa', '#baaaff', '#98ccff', '#eec5c1'];
const layout = (_, index) => ({length: 96, offset: 96 * index, index});
const horizontal = {waitForInteraction: true, itemVisiblePercentThreshold: 60};
const vertical = {itemVisiblePercentThreshold: 60};

function native(ref, flash) {
  const scroll = ref.current.getNativeScrollRef();
  return flash ? scroll.getNativeScrollRef() : scroll;
}

function Panel({flash, switchList}) {
  const Outer = flash ? FlashList : FlatList;
  const Inner = flash ? FlatList : FlashList;
  const shelf = useRef(null);
  const outer = useRef(null);
  const stats = useRef({inner: '-', outer: '-', x: 0, y: 0, hits: 0}).current;
  const innerVisible = useCallback(({viewableItems}) => { stats.inner = viewableItems.map(t => t.item).join(','); }, []);
  const outerVisible = useCallback(({viewableItems}) => { stats.outer = viewableItems.map(t => t.item).join(','); }, []);
  const [last, setLast] = useState('ready');
  function select(id) {
    const x = native(shelf, !flash).scrollLeft;
    const y = native(outer, flash).scrollTop;
    setLast(`${id} #${++stats.hits} x=${stats.x}/${x} y=${stats.y}/${y} inner=${stats.inner} outer=${stats.outer}`);
  }
  const title = `A Shelves ${flash ? 'Flash' : 'Flat'} ${last}`;
  const buttons = [
    ['Inner jump', () => shelf.current.scrollToOffset({offset: 480024, animated: false})],
    ['Clip', () => outer.current.scrollToOffset({offset: 144, animated: false})],
    ['Reset', () => {
      outer.current.scrollToOffset({offset: 0, animated: false});
      shelf.current.scrollToOffset({offset: 0, animated: false});
    }],
    ['Switch', switchList],
  ];
  const cell = ({item}) => <Pressable onPress={() => select(`C${item}`)}
    style={{width: 96, height: 96, backgroundColor: colors[item % colors.length]}}>
    <Text style={{padding: 6, fontSize: 17}}>{`Card ${item}`}</Text>
  </Pressable>;
  function render({item}) {
    if (item !== 1) return <Pressable onPress={() => select(`R${item}`)}
      style={{width: 576, height: 96, backgroundColor: item % 2 ? '#f3d5df' : '#d8ecbf'}}>
      <Text style={{padding: 12, fontSize: 18}}>{`Row ${item}`}</Text>
    </Pressable>;
    return <View style={{width: 576, height: 96}}>
      <Inner ref={shelf} horizontal data={data} keyExtractor={String} renderItem={cell}
        {...(flash ? {getItemLayout: layout} : {})} viewabilityConfig={horizontal} onViewableItemsChanged={innerVisible}
        onScroll={e => { stats.x = e.nativeEvent.contentOffset.x; }} scrollEventThrottle={16} />
    </View>;
  }
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{height: 48, fontSize: 15}}>{title}</Text>
    <View style={{height: 52, flexDirection: 'row'}}>
      {buttons.map(([text, fn]) => <Pressable key={text} style={{width: 144, backgroundColor: '#eef1f6'}} onPress={fn}>
        <Text style={{fontSize: 17, padding: 12}}>{text}</Text>
      </Pressable>)}
    </View>
    <View style={{width: 576, height: 384}}>
      <Outer ref={outer} data={rows} keyExtractor={String} renderItem={render} {...(flash ? {} : {getItemLayout: layout})}
        viewabilityConfig={vertical} onViewableItemsChanged={outerVisible} scrollEventThrottle={16}
        onScroll={e => { stats.y = e.nativeEvent.contentOffset.y; }} />
    </View>
  </View>;
}
function Shelves() {
  const [flash, setFlash] = useState(false);
  return <Panel key={String(flash)} flash={flash} switchList={() => setFlash(!flash)} />;
}
AppRegistry.registerComponent('Shelves', () => Shelves);
