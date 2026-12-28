import React, {useState} from 'react';
import {AppRegistry, Image, Text, View} from 'react-native';

const {png} = require('./data');
const large = 'data:image/png;base64,' + 'A'.repeat(16 * 1024 * 1024 - 256);
function Budget() {
  const [loaded, setLoaded] = useState(0);
  const [errors, setErrors] = useState(0);
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{height: 60, fontSize: 24}}>{`Budget ${loaded}/${errors}`}</Text>
    <Image source={loaded ? {uri: large} : null} onError={() => setErrors(n => n + 1)} style={{height: 20, width: 20}} />
    <Image source={{uri: png}} onLoad={() => setLoaded(n => n + 1)} onError={() => setErrors(n => n + 10)}
      tintColor={loaded ? '#00ff00' : '#ff0000'} style={{height: 90, width: 90}} />
  </View>;
}
AppRegistry.registerComponent('Images', () => Budget);
