import React, {useState} from 'react';
import {AppRegistry, Pressable, ScrollView, Text, TextInput, View} from 'react-native';

const colors = ['#ff9900', '#008855', '#243860'];
const tile = {alignItems: 'center', justifyContent: 'center'};

function useTracked(axis) {
  const ref = React.useRef(null);
  const [last, setLast] = useState([0, 0]);
  const [end, setEnd] = useState('-');
  const [bad, setBad] = useState(0);
  const [drags, setDrags] = useState(0);
  const dom = () => ref.current.getNativeScrollRef()[axis === 'y' ? 'scrollTop' : 'scrollLeft'];
  const round = Math.round;
  return {
    ref, end, bad, drags,
    show: `${round(last[0])}/${round(last[1])}`,
    handlers: {
      onScroll({nativeEvent: e}) { setLast([e.contentOffset[axis], dom()]); },
      onScrollBeginDrag() { setDrags(n => n + 1); },
      onMomentumScrollEnd({nativeEvent: e}) {
        const offset = e.contentOffset[axis];
        if (Math.abs(offset - dom()) > 0.01) setBad(n => n + 1);
        setEnd(`${round(offset)}/${round(dom())}`);
      },
    },
  };
}
function summary(tracked, extra) {
  const total = pick => tracked.reduce((n, t) => n + pick(t), 0);
  return `Keys ${tracked.map(t => t.show).join(' ')} e=${tracked.map(t => t.end).join('|')} mm=${total(t => t.bad)} x=${total(t => t.drags)} ${extra}`;
}
function action(text, left, run) {
  return <Pressable focusable={false} onPress={run} style={{...tile, position: 'absolute', left, top: 530, width: 140, height: 40, backgroundColor: '#dedede'}}>
    <Text>{text}</Text>
  </Pressable>;
}
function useFocus() {
  const [focused, setFocused] = useState('none');
  const focus = name => ({
    onFocus: event => { if (event.target === event.currentTarget) setFocused(name); },
    onBlur: event => { if (event.target === event.currentTarget) setFocused('none'); },
  });
  return [focused, focus];
}

function Column({onRow}) {
  const inner = useTracked('y');
  const outer = useTracked('y');
  const [focused, focus] = useFocus();
  const [hits, setHits] = useState(0);
  const [value, setValue] = useState('');
  const [off, setOff] = useState(false);
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{fontSize: 18}}>{summary([inner, outer], `f=${focused} h=${hits} [${value}] d=${+off}`)}</Text>
    <ScrollView ref={outer.ref} {...outer.handlers} style={{position: 'absolute', left: 40, top: 60, width: 300, height: 240, backgroundColor: '#eef8f8'}}>
      <ScrollView ref={inner.ref} {...inner.handlers} scrollEnabled={!off} style={{height: 120, flexGrow: 0, width: 300, backgroundColor: '#f5f5f5'}}>
        <Pressable {...focus('Load')} onPress={() => setHits(n => n + 1)} style={{...tile, height: 100, backgroundColor: colors[0]}}>
          <Text>Load</Text>
        </Pressable>
        <Pressable {...focus('More')} style={{...tile, height: 100, backgroundColor: colors[1]}}><Text>More</Text></Pressable>
        <Pressable {...focus('Next')} style={{...tile, height: 100, backgroundColor: colors[2]}}><Text style={{color: 'white'}}>Next</Text></Pressable>
      </ScrollView>
      <View style={{height: 200, backgroundColor: '#dedede'}}/>
      <Pressable {...focus('Open')} style={{...tile, height: 60, backgroundColor: '#1b364b'}}><Text style={{color: 'white'}}>Open</Text></Pressable>
      <TextInput {...focus('Type')} style={{height: 40, fontSize: 16, padding: 4, backgroundColor: '#eef2ff'}} placeholder="Type"
        placeholderTextColor="#485677" value={value} onChangeText={setValue}/>
      <View style={{height: 200, backgroundColor: '#dedede'}}/>
    </ScrollView>
    {action('Toggle', 40, () => setOff(v => !v))}
    {action('Row', 200, onRow)}
  </View>;
}
function Row({onColumn}) {
  const wrap = useTracked('y');
  const row = useTracked('x');
  const solo = useTracked('x');
  const [focused, focus] = useFocus();
  const [hits, setHits] = useState(0);
  const [off, setOff] = useState(false);
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{fontSize: 18}}>{summary([wrap, row, solo], `f=${focused} h=${hits} d=${+off}`)}</Text>
    <ScrollView ref={wrap.ref} {...wrap.handlers} style={{position: 'absolute', left: 40, top: 60, width: 400, height: 220, backgroundColor: '#eef8f8'}}>
      <ScrollView ref={row.ref} horizontal {...row.handlers} scrollEnabled={!off} style={{height: 100, flexGrow: 0, width: 400, backgroundColor: '#f5f5f5'}}>
        <Pressable {...focus('Pick')} onPress={() => setHits(n => n + 1)} style={{...tile, width: 150, height: 100, backgroundColor: colors[0]}}>
          <Text>Pick</Text>
        </Pressable>
        <Pressable {...focus('Quit')} style={{...tile, width: 150, height: 100, backgroundColor: colors[1]}}><Text>Quit</Text></Pressable>
        <Pressable {...focus('View')} style={{...tile, width: 150, height: 100, backgroundColor: colors[2]}}><Text style={{color: 'white'}}>View</Text></Pressable>
        <View style={{width: 200, height: 100, backgroundColor: '#dedede'}}/>
      </ScrollView>
      <View style={{height: 400, backgroundColor: '#dedede'}}/>
    </ScrollView>
    <ScrollView ref={solo.ref} horizontal focusable {...solo.handlers} {...focus('Solo')}
      style={{position: 'absolute', left: 40, top: 320, width: 400, height: 100, backgroundColor: '#f5f5f5'}}>
      <Pressable {...focus('Zulu')} style={{...tile, width: 200, height: 100, backgroundColor: '#7a1f1f'}}><Text style={{color: 'white'}}>Zulu</Text></Pressable>
      <View style={{width: 400, height: 100}}/>
    </ScrollView>
    {action('Toggle', 40, () => setOff(v => !v))}
    {action('Vertical', 200, onColumn)}
  </View>;
}
function KeyboardScroll() {
  const [panel, setPanel] = useState('column');
  return panel === 'column' ? <Column onRow={() => setPanel('row')}/> : <Row onColumn={() => setPanel('column')}/>;
}
AppRegistry.registerComponent('KeyboardScroll', () => KeyboardScroll);
