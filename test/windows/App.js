import React, {useEffect, useState} from 'react';
import {AppState, Pressable, Text, useWindowDimensions, View} from 'react-native';

export default function App() {
  const {width, height} = useWindowDimensions();
  const [state, setState] = useState(AppState.currentState);
  const [count, update] = useState(0);
  useEffect(() => {
    const listener = AppState.addEventListener('change', setState);
    return () => listener.remove();
  }, []);
  return <View style={{flex: 1, backgroundColor: '#dce9fb'}}>
    <View style={{height: 20, backgroundColor: state === 'active' ? '#147350' : '#6a737e'}} />
    <Text style={{fontSize: 32, margin: 24}}>{`Window ${width}x${height} count=${count} ${state}`}</Text>
    <Pressable onPress={() => update(n => n + 1)} style={{position: 'absolute', top: height - 96, left: width - 150,
      width: 130, height: 76, backgroundColor: ['#2848a2', '#ab3425', '#84249c', '#22651b'][count]}}>
      <Text style={{fontSize: 22, color: 'white', margin: 10}}>Add {count}</Text>
    </Pressable>
  </View>;
}
