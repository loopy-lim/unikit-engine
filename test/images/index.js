import React, {useEffect, useState} from 'react';
import {AppRegistry, Image, Text, View} from 'react-native';

const sources = [require('./red.jpg'), require('./green.jpeg'), require('./blue.png'), require('./still.gif')];
const webp = [require('./lossy.webp'), require('./lossless.webp'), require('./alpha.webp'), require('./pair.webp')];
const invalid = [require('./wrong.jpg'), require('./wrong.webp'), require('./animated.webp'), require('./huge-canvas.webp'), require('./huge-frame.webp'), require('./animated.gif'), require('./truncated.gif')];
const inline = require('./data');
const data = [inline.png, inline.jpeg, inline.lossy, inline.lossless, inline.alpha, inline.gif];
const sized = ({width, height}) => `${width}x${height}`;
const size = source => Image.getSize(Image.resolveAssetSource(source).uri).then(sized, () => 'rejected');
const uriSize = uri => Image.getSize(uri).then(sized, () => 'rejected');
const groups = [[sources, size], [webp, size], [invalid, size], [data, uriSize], [inline.rejected, uriSize]];
function Images() {
  const [sizes, setSizes] = useState('loading');
  const [events, setEvents] = useState(['', '', '', '']);
  const swap = events.every(sequence => sequence.includes('F'));
  const observe = (index, uri, width, height) => {
    const note = code => setEvents(last => last.map((value, i) => i === index ? value + code : value));
    return {
      onLoadStart: () => note('S'),
      onLoad: ({nativeEvent: {source}}) => note(source.uri === uri && source.width === width && source.height === height ? 'L' : '?'),
      onError: ({nativeEvent: {error}}) => note(error && !error.includes('data:') ? 'E' : '?'),
      onLoadEnd: () => note('F'),
    };
  };
  useEffect(() => {
    Promise.all(groups.map(([group, measure]) => Promise.all(group.map(measure))))
      .then(results => setSizes(results.map(group => group.join(' ')).join(' / ')));
  }, []);
  return <View style={{backgroundColor: 'white', flex: 1}}>
    <Text style={{height: 80, fontSize: 16, lineHeight: 19}}>Images {sizes} {events.join('/')}</Text>
    <View style={{flexDirection: 'row'}}>
      {sources.map(source => <Image key={source} source={source} style={{height: 100, width: 150}} />)}
    </View>
    <View style={{flexDirection: 'row'}}>
      {['cover', 'contain', 'stretch', 'center', 'repeat'].map(mode =>
        <Image key={mode} source={require('./bands.png')} resizeMode={mode} style={{width: 120, height: 120}} />)}
      <Image source={sources[2]} tintColor="#ff00ff" style={{width: 120, height: 120, borderRadius: 30}} />
    </View>
    <View style={{flexDirection: 'row'}}>
      <Image source={require('./only.png')} {...observe(0, Image.resolveAssetSource(require('./only.png')).uri, 80, 40)} resizeMode="center" style={{width: 120, height: 120}} />
      <Image source={swap ? null : sources[2]} style={{width: 120, height: 120, backgroundColor: '#ffaa00'}} />
      <Image source={[]} style={{width: 120, height: 120, backgroundColor: '#ffaa00'}} />
      <Image style={{width: 120, height: 120, backgroundColor: '#ffaa00'}} />
    </View>
    <View style={{flexDirection: 'row'}}>
      <Image source={webp[0]} style={{height: 100, width: 150}} />
      <Image source={webp[1]} style={{height: 100, width: 150}} />
      <Image source={webp[2]} style={{backgroundColor: '#ff00ff', height: 100, width: 150}} />
      <Image source={webp[3]} resizeMode="center" style={{height: 100, width: 150}} />
      <Image source={{uri: inline.gif}} style={{height: 100, width: 150}} />
    </View>
    <View style={{flexDirection: 'row'}}>
      <Image source={{uri: inline.png}} style={{height: 60, width: 90}} />
      <Image source={{uri: inline.jpeg}} style={{height: 60, width: 90}} />
      <Image source={{uri: inline.lossy}} style={{height: 60, width: 90}} />
      <Image source={{uri: inline.lossless}} style={{height: 60, width: 90}} />
      <Image source={{uri: inline.alpha}} style={{backgroundColor: '#ff00ff', height: 60, width: 90}} />
      <Image {...observe(1, inline.png, 75, 50)} source={{uri: swap ? inline.rejected[0] : inline.png}} style={{backgroundColor: '#ef9742', height: 60, width: 90}} />
      <Image {...observe(2)} source={{uri: inline.malformed}} style={{backgroundColor: '#fefaca', height: 60, width: 90}} />
      <Image {...observe(3, inline.png, 75, 50)} source={{uri: swap ? inline.png : inline.rejected[1]}} style={{height: 60, width: 90}} />
    </View>
  </View>;
}
AppRegistry.registerComponent('Images', () => Images);
