import React, {useEffect, useState} from 'react';
import {AppRegistry, Linking, Pressable, Text, View} from 'react-native';

let append;
function subscribe() {
  return Linking.addEventListener('url', ({url}) => append?.(url === 'demo://detail/73?q=%ED%95%9C#reply' ? 'D' : '?'));
}
let subscription = subscribe();

function Links() {
  const [events, setEvents] = useState('');
  useEffect(() => {
    append = letter => setEvents(previous => previous + letter);
    return () => { append = undefined; };
  }, []);
  function rotate() {
    console.log('Link owner busy');
    const until = performance.now() + 2200;
    while (performance.now() < until) {}
    subscription.remove();
    subscription = subscribe();
    setEvents('R');
  }
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{fontSize: 24, height: 64}}>{`Link restart ${events || '-'}`}</Text>
    <Pressable onPress={rotate} style={{height: 80, width: 240, backgroundColor: '#d5e5ff'}}>
      <Text style={{padding: 16, fontSize: 18}}>Renew subscription</Text>
    </Pressable>
  </View>;
}
AppRegistry.registerComponent('Links', () => Links);
