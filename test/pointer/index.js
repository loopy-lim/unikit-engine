import React, {useRef, useState} from 'react';
import {AppRegistry, Pressable, ScrollView, Text, TextInput, View} from 'react-native';

const shape = e => `${e.pointerType}:${Number(e.isPrimary)}:${e.button}/${e.buttons} shift=${Number(e.shiftKey)}`;

function Pointer() {
  const [events, setEvents] = useState('');
  const [revision, advance] = useState(0);
  React.useEffect(() => {
    if (revision === 0 || revision >= 7) return;
    const timer = setTimeout(() => { Bun.gc(true); advance(n => n + 1); }, 25);
    return () => clearTimeout(timer);
  }, [revision]);
  const [point, setPoint] = useState('-');
  const [hand, setHand] = useState(true);
  const [child, setChild] = useState(true);
  const [keys, setKeys] = useState('-');
  const [, refresh] = useState(0);
  const tally = useRef({press: [0, 0, 0], drag: [0, 0, 0], cap: [0, 0, 0, 0, 0], free: [0, 0, 0, 0], input: [0, 0, 0], up: '-', last: '-'}).current;
  const cap = useRef(null);
  const ancestor = useRef(null);
  const [removed, remove] = useState(false);
  const record = value => setEvents(prev => prev + value);
  const note = (group, index, e) => {
    tally[group][index] += 1;
    if (e) {
      tally.last = shape(e);
    }
    refresh(value => value + 1);
  };
  return <View pointerEvents="box-none" style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{height: 80, fontSize: 18}}>{`Pointer ${events || '-'} ${point} hand=${Number(hand)} keys=${keys} p=${tally.press.join('/')} d=${tally.drag.join('/')} c=${tally.cap.join('/')} f=${tally.free.join('/')} i=${tally.input.join('/')} u=${tally.up} e=${tally.last} rev=${revision} detached=${Number(removed)}`}</Text>
    <Pressable style={{height: 100, width: 250, cursor: hand ? 'pointer' : 'auto', backgroundColor: '#88ccee'}}
      onHoverIn={() => record('I')} onHoverOut={() => record('O')}
      onPointerDown={({nativeEvent: e}) => note('press', 1, e)}
      onPointerUp={({nativeEvent: e}) => note('press', 2, e)}
      onPress={() => {record('P'); setHand(value => !value); note('press', 0);}}>
      <Text style={{height: 50}}>Toggle cursor</Text>
    </Pressable>
    <TextInput style={{height: 70, width: 250}} placeholder="Text cursor"
      onPressIn={() => note('input', 0)} onPressOut={() => note('input', 1)} onPress={() => note('input', 2)} />
    <ScrollView style={{flexGrow: 0, height: 100, width: 250}}>
      <View style={{height: 96, backgroundColor: '#996699', cursor: 'pointer'}}
        onPointerEnter={() => record('E')} onPointerLeave={() => record('L')}
        onPointerDown={({nativeEvent: e}) => note('drag', 0, e)}
        onPointerUp={({nativeEvent: e}) => note('drag', 1, e)}
        onPointerCancel={({nativeEvent: e}) => note('drag', 2, e)}
        onPointerMove={({nativeEvent: e}) => {
          setPoint(`${e.pointerType}:${e.offsetX},${e.offsetY}`);
          setKeys(`${e.pointerId}/${Number(e.shiftKey)}/${e.buttons}`);
        }} />
      <View style={{height: 120, backgroundColor: '#ddaa44'}} />
    </ScrollView>
    <Pressable pointerEvents="box-none" collapsable={false} style={{width: 200, height: 90}}
      onHoverIn={() => record('A')} onHoverOut={() => record('B')}>
      {child && <Pressable onHoverIn={() => setChild(false)} style={{height: 90, backgroundColor: '#221144'}} />}
    </Pressable>
    <View pointerEvents="none" style={{position: 'absolute', left: 0, top: 80, width: 60, height: 100, cursor: 'auto'}} />
    <View ref={cap} style={{opacity: revision % 2 ? 0.99 : 1, position: 'absolute', left: 300, top: 80, width: 200, height: 100, backgroundColor: '#3388aa'}}
      onPointerDown={({nativeEvent: e}) => {note('cap', 0, e); cap.current.setPointerCapture(e.pointerId);}}
      onPointerUp={({nativeEvent: e}) => {
        tally.up = `${Math.round(e.offsetX)},${Math.round(e.offsetY)}`;
        note('cap', 1, e);
      }}
      onPointerCancel={({nativeEvent: e}) => note('cap', 2, e)}
      onGotPointerCapture={() => { note('cap', 3); advance(1); }}
      onLostPointerCapture={() => note('cap', 4)} />
    <View style={{position: 'absolute', left: 300, top: 200, width: 200, height: 100, backgroundColor: '#cc8844'}}
      onPointerEnter={() => note('free', 3)}
      onPointerDown={({nativeEvent: e}) => note('free', 0, e)}
      onPointerUp={({nativeEvent: e}) => note('free', 1, e)}
      onPointerCancel={({nativeEvent: e}) => note('free', 2, e)} />
    <View ref={ancestor} collapsable={false} style={{position: 'absolute', left: 300, top: 320, width: 200, height: 100}}
      onPointerDown={({nativeEvent: e}) => {record('D'); ancestor.current.setPointerCapture(e.pointerId);}}
      onGotPointerCapture={() => {record('G'); remove(true);}}
      onPointerUp={() => record('U')}
      onPointerCancel={({nativeEvent: e}) => {
        cap.current.setPointerCapture(e.pointerId);
        record(cap.current.hasPointerCapture(e.pointerId) ? 'X' : 'C');
      }}
      onLostPointerCapture={() => record('R')}>
      {!removed && <View collapsable={false} style={{flex: 1, backgroundColor: '#6688cc'}} onPointerDown={() => record('K')} />}
    </View>
  </View>;
}
AppRegistry.registerComponent('Pointer', () => Pointer);
