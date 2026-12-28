import React, {useLayoutEffect, useRef, useState} from 'react';
import {AppRegistry, Pressable, ScrollView, Text, TextInput, View, findNodeHandle} from 'react-native';
import {FlashList} from '@shopify/flash-list';
import ContextMenu from 'react-native-context-menu-view';

const data = Array.from({length: 10000}, (_, i) => i);
const actions = [{title: 'Inspect'}, {title: 'Archive'}];

function Cell({item, phase, origin, record}) {
  const menu = useRef(null);
  useLayoutEffect(() => {
    const tag = findNodeHandle(menu.current);
    if (!tag) throw new Error('Missing native menu');
    if (item === 0) origin.current = tag;
    else if (tag === origin.current) record('reuse', item);
  }, [item]);
  return <ContextMenu ref={menu} actions={actions}
    onPress={e => record('hit', `${item}/${e.nativeEvent.index}`)} onCancel={() => record('cancel', item)}
    style={{height: 48, backgroundColor: item % 2 ? '#cceadd' : '#d8edff'}}>
    <Text style={{fontSize: 20, padding: 10}}>{`Row ${item} rev ${phase}`}</Text>
  </ContextMenu>;
}

function Menus() {
  const ref = useRef(null);
  const origin = useRef(null);
  const [form, setForm] = useState(false);
  const [size, setSize] = useState(0);
  const [focus, setFocus] = useState(false);
  const [state, setState] = useState({phase: 0, cancel: '-', hit: '-', reuse: '-', y: 0});
  const {phase, cancel, hit, reuse, y} = state;
  const expanded = phase === 4 || phase === 6;
  const record = (key, value) => setState(old => ({
    ...old,
    [key]: (key === 'cancel' || key === 'hit') && old[key] !== '-' ? `${old[key]},${value}` : value,
  }));
  const arm = step => {
    record('phase', `arm${step}`);
    setTimeout(() => {
      record('phase', step);
      if (step === 2) ref.current.scrollToIndex({index: 5000, animated: false});
    }, 1400);
  };
  const row = item => <Cell item={item} phase={phase} origin={origin} record={record} />;
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{height: 40, fontSize: 16, padding: 8}}>
      {`A Menu phase=${phase} cancel=${cancel} hit=${hit} reuse=${reuse} y=${y} focus=${Number(focus)} size=${size}`}
    </Text>
    <View style={{height: 60, flexDirection: 'row'}}>
      {['Refresh', 'Jump', 'Open form', 'Shift form'].map((label, i) =>
        <Pressable key={label} onPress={() => {
          if (i === 2) {
            setForm(true);
            record('phase', 3);
          } else arm(i + 1);
        }} style={{width: 170, backgroundColor: '#eceffa', margin: 5}}>
          <Text style={{fontSize: 16, padding: 12}}>{label}</Text>
        </Pressable>)}
    </View>
    <View style={{height: 480, width: 720}}>
      {form ? <ScrollView>
        <View style={{height: expanded ? 600 : 0, backgroundColor: '#fee8dd'}} />
        {row(42)}
        <View collapsable={false}>
          <TextInput accessibilityLabel="Field" placeholder="Field" placeholderTextColor="#536575" submitBehavior="submit"
            onFocus={() => setFocus(true)} onBlur={() => setFocus(false)} onChangeText={text => setSize(text.length)}
            onSubmitEditing={() => record('phase', phase + 1)} style={{height: 48, fontSize: 20, backgroundColor: '#f2f2fd'}} />
        </View>
        <View style={{height: expanded ? 300 : 900, backgroundColor: '#ecf7ed'}} />
      </ScrollView> : <FlashList data={data} keyExtractor={String} ref={ref} renderItem={({item}) => row(item)}
        extraData={phase} scrollEventThrottle={16} onScroll={e => record('y', Math.round(e.nativeEvent.contentOffset.y))} />}
    </View>
  </View>;
}
AppRegistry.registerComponent('Menus', () => Menus);
