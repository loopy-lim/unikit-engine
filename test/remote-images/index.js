import React, {useEffect, useState} from 'react';
import {AppRegistry, Image, Pressable, Text, View} from 'react-native';
import base from './base';

const uri = path => `${base}/${path}?fixture=privateMarker`;
const paths = ['green', 'green', 'invalid', 'large', 'redirect', 'slow', 'remove'];
function Remote() {
  const [changed, change] = useState(false);
  const [checks, setChecks] = useState(0);
  const recheck = async () => {
    const {width, height} = await Image.getSize(uri('green'));
    if (width === 30 && height === 20) setChecks(n => n + 1);
  };
  const [size, setSize] = useState('-');
  const [events, setEvents] = useState(paths.map(() => ''));
  const note = (i, ch) => setEvents(old => old.map((s, j) => i === j ? s + ch : s));
  useEffect(() => {
    Image.getSize(uri('pending-size')).then(() => setSize('premature'), () => setSize('premature'));
    Promise.all(['green', 'invalid'].map(p => Image.getSize(uri(p)).then(({width, height}) => `${width}x${height}`, () => 'error')))
      .then(values => setSize(values.join('/')));
  }, []);
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{height: 80, fontSize: 19}}>{`A Remote ${size} ${events.join('/')} ${checks}`}</Text>
    <View style={{flexDirection: 'row'}}>{paths.map((path, i) => {
      if (i === 6 && changed) return null;
      const url = uri(i === 5 && changed ? 'blue' : path);
      return <Image key={i} source={{uri: url}} style={{width: 90, height: 90, backgroundColor: '#ff9900'}}
        onLoadStart={() => note(i, 'S')}
        onLoad={({nativeEvent: {source}}) => note(i, source.uri === url && source.width === 30 && source.height === 20 ? 'L' : '?')}
        onError={() => note(i, 'E')} onLoadEnd={() => note(i, 'F')} />;
    })}</View>
    <Pressable style={{width: 200, height: 60}} onPress={changed ? recheck : () => change(true)}><Text>{changed ? 'Check' : 'Replace'}</Text></Pressable>
  </View>;
}
AppRegistry.registerComponent('Remote', () => Remote);
