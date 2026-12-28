import React, {useState} from 'react';
import {AppRegistry, Pressable, Text, View} from 'react-native';

const sample = 'Hello 한글 🙂\nSecond line';
const block = (left, top, width = 320) => ({position: 'absolute', left, top, width, fontSize: 24, color: 'black'});

function Typography() {
  const [metrics, setMetrics] = useState('pending');
  const [wide, setWide] = useState(true);
  const [allowed, setAllowed] = useState(true);
  const [count, setCount] = useState(0);
  function measure({nativeEvent: {lines}}) {
    const joined = lines.map(line => line.text).join('');
    const valid = lines.length >= 2 && joined === sample && lines.every((line, i) =>
      Number.isFinite(line.x) && line.y === (i === 0 ? 0 : lines[i-1].y + lines[i-1].height) &&
      line.width > 0 && line.height > 0 && line.ascender > 0 && line.descender <= 0 &&
      line.capHeight > 0 && line.xHeight > 0);
    setMetrics(`${valid ? 'ok' : 'fail'}:${lines.length}`);
    setCount(n => n + 1);
  }
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={block(20, 10, 550)}>A Typography {metrics} events={count}</Text>
    <Pressable style={{...block(560, 8, 210), height: 44, backgroundColor: '#3377cc'}} onPress={() => setWide(v => !v)} />
    <Text selectable pointerEvents={allowed ? 'auto' : 'none'} onTextLayout={measure} style={block(30, 70, wide ? 320 : 100)}>{sample}</Text>
    <View onPointerEnter={() => setAllowed(false)} onPointerLeave={() => setAllowed(true)}
      style={{position: 'absolute', top: 520, left: 550, width: 160, height: 50, backgroundColor: allowed ? '#aaccff' : '#112233'}} />
    <Text onTextLayout={() => {}} style={{...block(390, 530, 8), height: 8, padding: 12, overflow: 'hidden'}}>Tiny</Text>
    <View style={{position: 'absolute', top: 520, left: 30, width: 200, height: 60, borderRadius: '50%', backgroundColor: '#aa2266'}} />
    <Text style={{...block(380, 70), textAlign: 'right'}}>Right</Text>
    <Text style={{...block(380, 120), writingDirection: 'rtl', textAlign: 'auto'}}>שלום</Text>
    <Text style={block(30, 250)}>MMMM</Text>
    <Text style={{...block(30, 300), letterSpacing: 10}}>MMMM</Text>
    <Text style={block(380, 250)}><Text style={{textDecorationLine: 'underline line-through', textDecorationColor: '#ff0000'}}>MMMMM</Text>MM</Text>
    {['dotted', 'dashed', 'solid'].map((borderStyle, i) => <View key={borderStyle} style={{
      position: 'absolute', top: 400, left: 30 + i*250, width: 200, height: 100,
      borderWidth: 6, borderRadius: 16, borderStyle, borderColor: '#0033ee', backgroundColor: '#eeffee',
    }} />)}
  </View>;
}
AppRegistry.registerComponent('Typography', () => Typography);
