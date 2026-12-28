import React, {useEffect, useState} from 'react';
import {AppRegistry, Image, Text, View} from 'react-native';

const uri = 'https://raw.githubusercontent.com/github/explore/main/topics/react/react.png';
function HTTPS() {
  const [size, setSize] = useState('-');
  const [events, setEvents] = useState('');
  useEffect(() => {
    Image.getSize(uri).then(({width, height}) => setSize(`${width}x${height}`));
  }, []);
  return <View>
    <Image source={{uri}} style={{width: 288, height: 288}}
      onLoadStart={() => setEvents(s => s + 'S')}
      onLoad={({nativeEvent: {source}}) => setEvents(s => s + (source.uri === uri && source.width === 288 && source.height === 288 ? 'L' : '?'))}
      onLoadEnd={() => setEvents(s => s + 'F')} />
    <Text>{`${size} ${events}`}</Text>
  </View>;
}
AppRegistry.registerComponent('HTTPS', () => HTTPS);
