import React, {useState} from 'react';
import {AppRegistry, Pressable, RefreshControl, ScrollView, View, Text} from 'react-native';

function ScrollEvents() {
  const scroll = React.useRef(null);
  const [samples, setSamples] = useState('-');
  const [dom, setDom] = useState(0);
  const [throttle, setThrottle] = useState(10000);
  React.useEffect(() => {
    const id = setInterval(() => setDom(scroll.current.getNativeScrollRef().scrollTop), 40);
    return () => clearInterval(id);
  }, []);
  const add = item => setSamples(s => `${s}/${item}`);
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{fontSize: 20}}>{`A Events ${throttle} ${samples} dom=${dom}`}</Text>
    <ScrollView ref={scroll} style={{position: 'absolute', left: 40, top: 80, width: 320, height: 400}}
      scrollEventThrottle={throttle} onScrollBeginDrag={() => setSamples('B')}
      onScroll={e => add(e.nativeEvent.contentOffset.y)} onScrollEndDrag={e => add(`E${e.nativeEvent.contentOffset.y}`)}
      onMomentumScrollBegin={() => add('M')} onMomentumScrollEnd={e => add(`S${e.nativeEvent.contentOffset.y}`)}>
      <View style={{height: 100, backgroundColor: '#112233'}} />
      <View style={{height: 800, backgroundColor: '#f0f2f8'}} />
    </ScrollView>
    <Pressable onPress={() => setThrottle(16)} style={{position: 'absolute', left: 440, top: 80, width: 180, height: 52}}>
      <Text>Every frame</Text>
    </Pressable>
    <Pressable onPress={() => setThrottle(-1)} style={{position: 'absolute', left: 440, top: 160, width: 180, height: 52}}>
      <Text>Boundaries</Text>
    </Pressable>
  </View>;
}

function BackButton({onBack}) {
  return <Pressable onPress={onBack} style={{position: 'absolute', left: 440, top: 80, width: 180, height: 52, backgroundColor: '#cceeff'}}>
    <Text style={{fontSize: 18, padding: 10}}>Back</Text>
  </Pressable>;
}

function NestedRefresh({onBack}) {
  const [outer, setOuter] = useState(0);
  const [inner, setInner] = useState(0);
  const [requests, setRequests] = useState(0);
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{height: 60, fontSize: 20}}>{`A Nested ${requests} out=${outer} in=${inner}`}</Text>
    <ScrollView onScroll={e => setOuter(Math.round(e.nativeEvent.contentOffset.y))}
      style={{position: 'absolute', left: 40, top: 80, width: 320, height: 400, backgroundColor: '#f0f2f8'}}>
      <ScrollView style={{height: 160, backgroundColor: '#112233'}}
        onScroll={e => setInner(Math.round(e.nativeEvent.contentOffset.y))}
        refreshControl={outer === 0 ? <RefreshControl refreshing={false} tintColor="#9900ff" progressViewOffset={10}
          onRefresh={() => setRequests(n => n + 1)} /> : undefined}>
        <View style={{height: 120, backgroundColor: '#112233'}} />
      </ScrollView>
      <View style={{height: 40, backgroundColor: '#ff8800'}} />
      <View style={{height: 600, backgroundColor: '#f0f2f8'}} />
    </ScrollView>
    <BackButton onBack={onBack} />
  </View>;
}

function LiveRefresh({onBack}) {
  const [offset, setOffset] = useState(0);
  const [enabled, setEnabled] = useState(true);
  const [phases, setPhases] = useState('-');
  const [requests, setRequests] = useState(0);
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{height: 60, fontSize: 20}}>{`A Live ${requests} enabled=${+enabled} y=${offset} ${phases}`}</Text>
    <ScrollView style={{position: 'absolute', left: 40, top: 80, width: 320, height: 400, backgroundColor: '#f0f2f8'}}
      onScroll={e => {
        const y = Math.round(e.nativeEvent.contentOffset.y);
        setOffset(y);
        if (y >= 30) setEnabled(false);
      }}
      onScrollBeginDrag={() => setPhases('B')}
      onScrollEndDrag={e => setPhases(p => `${p}/E${Math.round(e.nativeEvent.contentOffset.y)}`)}
      refreshControl={enabled ? <RefreshControl refreshing={false} tintColor="#9900ff" progressViewOffset={10}
        onRefresh={() => setRequests(n => n + 1)} /> : undefined}>
      <View style={{height: 100, backgroundColor: '#112233'}} />
      <View style={{height: 800, backgroundColor: '#f0f2f8'}} />
    </ScrollView>
    <BackButton onBack={onBack} />
  </View>;
}

function PullRefresh() {
  const [busy, setBusy] = useState(false);
  const [requests, setRequests] = useState(0);
  const [enabled, setEnabled] = useState(true);
  const [offset, setOffset] = useState(0);
  const [short, setShort] = useState(false);
  const [example, setExample] = useState(null);
  if (example === 'Events') return <ScrollEvents />;
  if (example === 'Nested') return <NestedRefresh onBack={() => setExample(null)} />;
  if (example === 'Live') return <LiveRefresh onBack={() => setExample(null)} />;
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{height: 60, fontSize: 20}}>A Pull Refresh {requests} busy={+busy} enabled={+enabled} y={offset} short={+short}</Text>
    <ScrollView style={{position: 'absolute', left: 40, top: 80, width: 320, height: 400, backgroundColor: '#f0f2f8'}}
      onScroll={e => setOffset(Math.round(e.nativeEvent.contentOffset.y))}
      refreshControl={enabled ? <RefreshControl refreshing={busy} tintColor="#9900ff" progressViewOffset={10}
        onRefresh={() => { setRequests(n => n + 1); if (requests !== 2) setBusy(true); }} /> : undefined}>
      <View style={{height: short ? 120 : 900, backgroundColor: '#112233'}} />
    </ScrollView>
    {['Finish', 'Toggle', 'Size', 'Events', 'Nested', 'Live'].map((name, i) => <Pressable key={name} onPress={() => {
      if (i === 0) setBusy(false);
      if (i === 1) setEnabled(v => !v);
      if (i === 2) setShort(v => !v);
      if (i >= 3) setExample(name);
    }} style={{position: 'absolute', top: 80+i*80, left: 440, width: 180, height: 52, backgroundColor: '#cceeff'}}>
      <Text style={{fontSize: 18, padding: 10}}>{name}</Text>
    </Pressable>)}
  </View>;
}
AppRegistry.registerComponent('PullRefresh', () => PullRefresh);
