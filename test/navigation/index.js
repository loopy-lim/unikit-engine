import React, {useState} from 'react';
import {AppRegistry, Pressable, ScrollView, Text, TextInput, View} from 'react-native';

const field = {width: 280, height: 40, fontSize: 20, backgroundColor: '#eef2ff', padding: 6};
function Pages() {
  const [page, setPage] = useState(0);
  const [outer, setOuter] = useState(0);
  const [snap, setSnap] = useState(0);
  const [align, setAlign] = useState('start');
  const [points, setPoints] = useState('');
  const row = React.useRef(null);
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{fontSize: 18}}>{`Pages ${page}/${outer} x=${snap} ${align} ${points}`}</Text>
    <ScrollView style={{position: 'absolute', left: 40, top: 80, width: 300, height: 200}}
      onScroll={e => setOuter(e.nativeEvent.contentOffset.y)}>
      <ScrollView pagingEnabled style={{height: 120, flexGrow: 0}} onScroll={e => setPage(e.nativeEvent.contentOffset.y)}>
        {['#ff9900', '#008855', '#243860'].map(color => <View key={color} style={{height: 120, backgroundColor: color}} />)}
        <View style={{height: 40, backgroundColor: '#ffeedd'}} />
      </ScrollView>
      <View style={{height: 350, backgroundColor: '#dedede'}} />
    </ScrollView>
    <ScrollView horizontal ref={row} pagingEnabled disableIntervalMomentum snapToInterval={120} snapToAlignment={align}
      snapToOffsets={points ? [80, 245, 390] : undefined} snapToStart={points !== 'free'} snapToEnd={points !== 'free'}
      style={{position: 'absolute', left: 40, top: 320, width: 300, height: 100}}
      onScroll={e => setSnap(e.nativeEvent.contentOffset.x)}>
      <View style={{width: 800, backgroundColor: '#008855'}} />
    </ScrollView>
    <Pressable onPress={() => {setPoints(points ? 'free' : 'fixed'); row.current.scrollTo({x: 0, animated: false});}}
      style={{position: 'absolute', left: 230, top: 450, width: 140, height: 40, backgroundColor: '#dedede'}}><Text>Points</Text></Pressable>
    <Pressable onPress={() => {setAlign(align === 'start' ? 'center' : 'end'); row.current.scrollTo({x: 0, animated: false});}}
      style={{position: 'absolute', left: 40, top: 450, width: 140, height: 40, backgroundColor: '#dedede'}}><Text>Switch</Text></Pressable>
  </View>;
}
function Axes() {
  const [pages, setPages] = useState(false);
  const row = React.useRef(null);
  const column = React.useRef(null);
  const [loaded, setLoaded] = useState(false);
  const [x, setX] = useState('-');
  const [y, setY] = useState('-');
  const [result, setResult] = useState('-');
  const [enabled, setEnabled] = useState(true);
  const [pressed, setPressed] = useState(0);
  if (pages) return <Pages />;
  const actions = [
    ['To', () => row.current.scrollTo({x: 125, animated: false})],
    ['End', () => row.current.scrollToEnd({animated: true})],
    ['Reset', () => row.current.scrollTo({x: -20, animated: false})],
    ['Down', () => column.current.scrollToEnd({animated: false})],
    ['Up', () => column.current.scrollTo({y: 75, animated: true})],
    ['Disable', () => setEnabled(false)],
    ['Flash', () => { row.current.flashScrollIndicators(); column.current.flashScrollIndicators(); }],
  ];
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{fontSize: 18}}>{`Axes ${x} ${y} read=${result} hits=${pressed} enabled=${enabled}`}</Text>
    <View style={{position: 'absolute', left: 20, top: 40, flexDirection: 'row'}}>
      {actions.map(([name, run]) => <Pressable key={name} focusable={false} onPress={run} style={{width: 100, height: 40, backgroundColor: '#dedede'}}>
        <Text>{name}</Text>
      </Pressable>)}
    </View>
    <ScrollView ref={row} horizontal indicatorStyle="white" scrollEnabled={enabled} contentOffset={{x: 25, y: 0}}
      style={{position: 'absolute', left: 40, top: 120, width: 300, height: 100}}
      onScroll={({nativeEvent: e}) => setX(`${e.contentOffset.x}/${e.contentOffset.y}/${e.layoutMeasurement.width}/${e.contentSize.width}`)}>
      {loaded && <>
      <View style={{width: 200, backgroundColor: '#ff9900'}} />
      <View style={{width: 300, backgroundColor: '#008855'}} />
      <Pressable onFocus={() => setResult(row.current.getNativeScrollRef().scrollLeft)}
        onPress={() => {setPressed(n => n + 1); setResult(row.current.getNativeScrollRef().scrollLeft);}}
        style={{width: 100, height: 100, backgroundColor: '#243860'}} />
      </>}
    </ScrollView>
    <Pressable focusable={false} onPress={() => loaded ? setPages(true) : setLoaded(true)} style={{position: 'absolute', top: 450, left: 40, width: 140, height: 40, backgroundColor: '#dedede'}}><Text>{loaded ? 'Pages' : 'Load'}</Text></Pressable>
    <ScrollView ref={column} showsVerticalScrollIndicator={enabled} style={{position: 'absolute', left: 40, top: 250, width: 300, height: 100}}
      onScroll={({nativeEvent: e}) => setY(`${e.contentOffset.x}/${e.contentOffset.y}`)}>
      <View style={{height: 350, backgroundColor: '#ffeedd'}} />
    </ScrollView>
  </View>;
}
function Navigation() {
  const [axes, setAxes] = useState(false);
  const outerRef = React.useRef(null);
  const innerRef = React.useRef(null);
  const [dom, setDom] = useState('-');
  const [atFocus, setAtFocus] = useState('-');
  const [inner, setInner] = useState('-');
  const [outer, setOuter] = useState('-');
  const [focused, setFocused] = useState('none');
  const [count, setCount] = useState(0);
  const [value, setValue] = useState('');
  const [blurs, setBlurs] = useState(0);
  const measure = set => ({nativeEvent: e}) => set(`${e.contentOffset.y}/${e.layoutMeasurement.height}/${e.contentSize.height}`);
  const offsets = () => `${innerRef.current.getNativeScrollRef().scrollTop}/${outerRef.current.getNativeScrollRef().scrollTop}`;
  const focus = name => ({onFocus: () => {
    setFocused(name);
    setAtFocus(offsets());
  }, onBlur: () => setBlurs(n => n+1)});
  if (axes) return <Axes />;
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Pressable focusable={false} style={{position: 'absolute', top: 450, left: 40, width: 140, height: 40, backgroundColor: '#dedede'}} onPress={() => setAxes(true)}><Text>Switch</Text></Pressable>
    <Text style={{fontSize: 18}}>{`Nav ${inner} ${outer} ${focused} ${count} [${value}] blur=${blurs} dom=${dom} at=${atFocus}`}</Text>
    <TextInput {...focus('first')} style={{...field, position: 'absolute', top: 40, left: 40}} placeholderTextColor="#485677" placeholder="First" />
    <ScrollView ref={outerRef} style={{position: 'absolute', top: 100, left: 40, width: 400, height: 240, backgroundColor: '#eef8f8'}} onScroll={measure(setOuter)} scrollEventThrottle={16}>
      <ScrollView ref={innerRef} style={{height: 120, flexGrow: 0, width: 340, backgroundColor: '#f5f5f5'}} onScroll={measure(setInner)} scrollEventThrottle={16}>
        <View style={{height: 280}}>
          <View style={{height: 50, backgroundColor: '#ffaa00'}}/>
          <TextInput {...focus('skipped')} tabIndex={-1} style={field} placeholderTextColor="#485677" placeholder="Skip" />
          <TextInput {...focus('disabled')} editable={false} style={field} placeholderTextColor="#485677" placeholder="Disabled" />
          <TextInput {...focus('nested')} style={field} value={value} onChangeText={setValue} placeholderTextColor="#485677" placeholder="Nested" />
        </View>
      </ScrollView>
      <View style={{height: 200}} />
      <View collapsable={false} style={{opacity: count >= 3 ? 0 : 1}}>
      <Pressable {...focus('button')} accessibilityRole="button" onPress={() => {
        setCount(n => n+1);
        setDom(offsets());
      }} style={{height: 48, width: 240, backgroundColor: '#1b364b'}}>
        <Text style={{color: 'white', fontSize: 20}}>Submit</Text>
      </Pressable>
      </View>
      <View style={{height: 32}} />
    </ScrollView>
    <TextInput {...focus('last')} style={{...field, position: 'absolute', top: 370, left: 40}} placeholderTextColor="#485677" placeholder="Last" />
  </View>;
}
AppRegistry.registerComponent('Navigation', () => Navigation);
