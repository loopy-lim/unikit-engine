import React, {useEffect, useRef, useState} from 'react';
import {AppRegistry, Pressable, ScrollView, Text, TextInput, TurboModuleRegistry, useColorScheme, View} from 'react-native';

function MobileCounter() {
  const [count, setCount] = useState(null);
  const [query, setQuery] = useState('');
  const list = useRef(null);
  const dark = useColorScheme() === 'dark';
  const storage = TurboModuleRegistry.getEnforcing('RNCAsyncStorage');
  useEffect(() => {
    storage.multiGet(['counter'], (error, pairs) => {
      if (error) throw new Error('Cannot read counter');
      setCount(Number(pairs[0][1] ?? 0));
    });
  }, [storage]);
  function increment() {
    const next = count + 1;
    storage.multiSet([['counter', String(next)]], error => {
      if (error) throw new Error('Cannot save counter');
      setCount(next);
    });
  }
  return (
    <View style={{flex: 1, padding: 24, paddingTop: 80, backgroundColor: dark ? '#141d2c' : '#f4f7fc'}}>
      <Text style={{fontSize: 22, color: dark ? '#ffffff' : '#27324b'}}>UniKit Engine</Text>
      <Pressable disabled={count === null} onPress={increment} style={{height: 130, marginTop: 24, borderRadius: 20,
        alignItems: 'center', justifyContent: 'center', backgroundColor: count % 2 ? '#167353' : '#2350ba'}}>
        <Text style={{fontSize: 30, color: '#ffffff'}}>Count: {count}</Text>
      </Pressable>
      <TextInput value={query} onChangeText={setQuery} placeholder="Type here" style={{height: 52, marginTop: 12, padding: 8,
        color: '#27324b', backgroundColor: query === '한글🚆' || query === 'Train' ? '#fac856' : '#ffffff'}} />
      <ScrollView ref={list} style={{marginTop: 24}}>
        <Pressable onPress={() => list.current.scrollToEnd({animated: true})}
          style={{height: 64, justifyContent: 'center', backgroundColor: '#dce7fa'}}>
          <Text style={{fontSize: 18, color: '#27324b'}}>Scroll to last row</Text>
        </Pressable>
        {Array.from({length: 23}, (_, i) => <View key={i} style={{height: 64, justifyContent: 'center',
          backgroundColor: i === 22 ? '#b8e5d5' : '#f4f7fc'}}>
          <Text style={{fontSize: 18, color: '#27324b'}}>Row {i + 2}</Text>
        </View>)}
      </ScrollView>
    </View>
  );
}
AppRegistry.registerComponent('MobileCounter', () => MobileCounter);
