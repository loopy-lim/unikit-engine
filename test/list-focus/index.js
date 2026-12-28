import React, {useLayoutEffect, useMemo, useRef, useState} from 'react';
import {AppRegistry, Modal, Pressable, ScrollView, Text, TextInput, View} from 'react-native';
import {FlashList} from '@shopify/flash-list';

const data = Array.from({length: 10000}, (_, i) => i);
const keyExtractor = String;
function Cell({item, report, watch}) {
  const cell = useRef(null);
  useLayoutEffect(() => {
    if (watch.current?.cell === cell && watch.current.item !== item) report('reused', item);
  }, [item]);
  const focus = id => {
    watch.current = {cell, item};
    report('focus', id);
  };
  const blur = () => report('focus', '-');
  return <View style={{height:48, flexDirection:'row', backgroundColor:item%2 ? '#cceadd' : '#d8edff'}}>
    <Pressable accessibilityRole="button" accessibilityLabel={`Pick row ${item}`} style={{width:480}}
      onFocus={() => focus(item)} onBlur={blur} onPress={() => report('hit', item)}>
      <Text style={{fontSize:22, padding:8}}>Row {item}</Text>
    </Pressable>
    <ScrollView horizontal style={{width:240}}>
      <TextInput accessibilityLabel={`Edit row ${item}`} placeholder="Edit" placeholderTextColor="#536575" submitBehavior="submit"
        style={{width:260, fontSize:18, backgroundColor:'white', margin:4}}
        onFocus={() => focus(`edit${item}`)} onBlur={blur} onSubmitEditing={() => report('submit', item)}
        onChangeText={() => report('typed', item)} />
    </ScrollView>
  </View>;
}
function Focus() {
  const ref = useRef(null);
  const watch = useRef(null);
  const [modal, setModal] = useState(false);
  const [state, setState] = useState({focus:'-', hit:'-', reused:'-', count:0, y:0, typed:'-'});
  const renderItem = useMemo(() => {
    const report = (key, item) => {
      setState(v => ({...v, [key]:item, count:v.count+Number(key === 'hit'),
        reused:key === 'focus' && item !== '-' ? '-' : key === 'reused' ? item : v.reused}));
      if (key === 'submit') ref.current.scrollToIndex({index:8000, animated:false});
      if (key === 'hit' && item === 0) ref.current.scrollToIndex({index:5000, animated:false});
      if (key === 'hit' && item === 8000) setModal(true);
    };
    return ({item}) => <Cell item={item} report={report} watch={watch} />;
  }, []);
  return <View style={{flex:1, backgroundColor:'white'}}>
    <Text style={{height:70, fontSize:18, padding:12}}>{`A Recycle focus=${state.focus} count=${state.count} hit=${state.hit} reused=${state.reused} y=${state.y} typed=${state.typed}`}</Text>
    <View style={{height:480, width:720}}>
      <FlashList data={data} keyExtractor={keyExtractor} ref={ref} renderItem={renderItem}
        scrollEventThrottle={16} onScroll={e=>{const y=Math.round(e.nativeEvent.contentOffset.y); setState(v=>({...v,y}));}} />
    </View>
    <Modal visible={modal} transparent onRequestClose={() => setModal(false)}>
      <Pressable accessibilityLabel="Move list" onPress={() => ref.current.scrollToIndex({index:2000, animated:false})}
        style={{margin:200, padding:24, backgroundColor:'white'}}><Text>Move list</Text></Pressable>
    </Modal>
  </View>;
}
AppRegistry.registerComponent('Focus', () => Focus);
