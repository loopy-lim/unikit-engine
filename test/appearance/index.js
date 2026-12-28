import React, {useEffect, useState} from 'react';
import {AccessibilityInfo, Appearance, AppRegistry, Pressable, Text, useColorScheme, View} from 'react-native';

const buttons = [['Light', 'light'], ['Dark', 'dark'], ['Auto', 'auto'], ['None', 'unspecified']];
const box = {width: 110, height: 50, backgroundColor: '#eeeeee'};

function AppearanceApp() {
  const [first] = useState(() => Appearance.getColorScheme());
  const revert = React.useRef(false);
  const hook = useColorScheme();
  const [last, setLast] = useState('-');
  const [events, setEvents] = useState(0);
  const [bad, setBad] = useState('-');
  const [prefs, setPrefs] = useState('');
  const [watch, setWatch] = useState(true);
  const [readback, setReadback] = useState('-');
  const read = async () => {
    const values = await Promise.all([AccessibilityInfo.isScreenReaderEnabled(), AccessibilityInfo.isReduceMotionEnabled()]);
    setReadback(values.map(Number).join('/'));
  };
  useEffect(() => {
    read();
    if (!watch) return;
    const reader = AccessibilityInfo.addEventListener('screenReaderChanged', value => setPrefs(s => s + 'S' + Number(value)));
    const reduced = AccessibilityInfo.addEventListener('reduceMotionChanged', value => setPrefs(s => s + 'M' + Number(value)));
    return () => { reader.remove(); reduced.remove(); };
  }, [watch]);
  useEffect(() => {
    const subscription = Appearance.addChangeListener(({colorScheme}) => {
      setEvents(count => count + 1);
      setLast(colorScheme);
      if (revert.current) {
        revert.current = false;
        Appearance.setColorScheme(first);
      }
    });
    return () => subscription.remove();
  }, []);
  const dark = hook === 'dark';
  return <View style={{flex: 1, backgroundColor: dark ? '#16243b' : '#fafbfd'}}>
    <Text style={{fontSize: 17, height: 40, color: dark ? '#ffffff' : '#000000'}}>{`Appearance first=${first} scheme=${Appearance.getColorScheme()} hook=${hook} last=${last} events=${events} bad=${bad} prefs=${prefs} watch=${Number(watch)} read=${readback}`}</Text>
    <View style={{height: 60, flexDirection: 'row'}}>
      {buttons.map(([label, value]) => <Pressable key={label} onPress={() => Appearance.setColorScheme(value)} style={box}><Text>{label}</Text></Pressable>)}
      <Pressable onPress={() => {
        try {
          Appearance.setColorScheme('purple');
          setBad('accepted');
        } catch (error) {
          setBad('rejected');
        }
      }} style={box}><Text>Bad</Text></Pressable>
      <Pressable onPress={() => setWatch(false)} style={box}><Text>Stop</Text></Pressable>
      <Pressable onPress={read} style={box}><Text>Read</Text></Pressable>
    </View>
    <Pressable style={box} onPress={() => {
      revert.current = true;
      Appearance.setColorScheme(first === 'dark' ? 'light' : 'dark');
    }}><Text>Revert</Text></Pressable>
  </View>;
}
AppRegistry.registerComponent('Appearance', () => AppearanceApp);
