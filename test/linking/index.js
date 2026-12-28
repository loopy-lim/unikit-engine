import React, {useEffect, useRef, useState} from 'react';
import {AppRegistry, Linking, Pressable, Text, View} from 'react-native';

function Links() {
  const [route, setRoute] = useState('waiting');
  const [count, setCount] = useState(2);
  const [events, setEvents] = useState('');
  const initial = useRef();
  useEffect(() => {
    Promise.all([Linking.getInitialURL(), Linking.getInitialURL()]).then(([a, b]) => {
      initial.current = a;
      if (a !== b) return setRoute('changed');
      if (a === null) return setRoute('none');
      const [scheme, path] = a.split('://');
      if (scheme === 'demo' && path === 'detail/42?q=%ED%95%9C#reply') return setRoute('detail');
      if (scheme === 'https' && path === 'example.org/inbox') return setRoute('inbox');
      setRoute('invalid');
    });
  }, []);
  useEffect(() => {
    if (!count) return;
    const first = Linking.addEventListener('url', ({url}) => {
      const name = url === 'demo://detail/73?q=%ED%95%9C#reply' ? 'D' :
        url === 'demo://inbox/한글' ? 'I' : '?';
      Linking.getInitialURL().then(value => setEvents(old => old + (value === initial.current ? name : '!')));
    });
    return () => first.remove();
  }, [count > 0]);
  useEffect(() => {
    if (count !== 2) return;
    const second = Linking.addEventListener('url', () => setEvents(old => old + 'B'));
    return () => second.remove();
  }, [count]);
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{fontSize: 24, height: 64}}>{`Launch ${route} listeners=${count} received=${events || '-'}`}</Text>
    <Pressable onPress={() => setCount(c => c ? c - 1 : 2)} style={{height: 80, width: 240, backgroundColor: '#d5e5ff'}}>
      <Text style={{padding: 16, fontSize: 18}}>Subscriptions</Text>
    </Pressable>
  </View>;
}
AppRegistry.registerComponent('Links', () => Links);
