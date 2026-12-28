import React, {useLayoutEffect, useRef, useState} from 'react';
import {AccessibilityInfo, AppRegistry, FlatList, Pressable, Text, View} from 'react-native';

import Screen from 'react-native-screens/src/fabric/ScreenNativeComponent';

const data = Array.from({length: 10000}, (_, i) => i);
const keyExtractor = item => String(item);
const layout = (_, index) => ({index, length: 48, offset: index * 48});
const palette = ['#d8edff', '#ffe8c4', '#cceadd'];

const headers = Array.from({length: 1000}, (_, i) => i * 10);
const samples = ['FlashVariable', 'Sticky', 'Measured', 'Flash', 'Flat', 'Legend', 'Variable'];

function Row({item, stats, select, variable, header}) {
  const previous = useRef(item);
  useLayoutEffect(() => {
    stats.live++;
    stats.peak = Math.max(stats.peak, stats.live);
    return () => { stats.live--; };
  }, [stats]);
  useLayoutEffect(() => {
    if (previous.current !== item) stats.reused++;
    previous.current = item;
  }, [item, stats]);
  return <Pressable onPress={() => select(item)} style={{height: variable ? (item % 2 ? 56 : 40) : 48, backgroundColor: header ? (item % 20 ? '#f49933' : '#238866') : palette[item % 3], justifyContent: 'center'}}>
    <Text style={{fontSize: 22, marginLeft: 20}}>Row {item}</Text>
  </Pressable>;
}

function Sample({name, change}) {
  const sticky = name === 'Sticky';
  const measured = name === 'Measured';
  const flash = name === 'Flash' || name === 'FlashVariable' || sticky;
  const legend = name === 'Legend' || name === 'Variable';
  const List = flash ? require('@shopify/flash-list').FlashList : legend ? require('@legendapp/list/react-native').LegendList : FlatList;
  const ref = useRef(null);
  const [rows, setRows] = useState(data);
  const [activity, setActivity] = useState(2);
  const [layer, setLayer] = useState(2);
  const viewability = useRef({waitForInteraction: true, itemVisiblePercentThreshold: 90}).current;
  const onVisible = React.useCallback(({viewableItems}) => {
    stats.visible = viewableItems.map(v => v.item).join(',');
  }, []);
  const stats = useRef({live: 0, peak: 0, reused: 0, events: '', y: 0}).current;
  const [result, setResult] = useState('ready');
  const [prefs, setPrefs] = useState('');
  React.useEffect(() => {
    Promise.all([AccessibilityInfo.isScreenReaderEnabled(), AccessibilityInfo.isReduceMotionEnabled()])
      .then(([reader, reduced]) => setPrefs(`${Number(reader)}/${Number(reduced)}`));
  }, []);
  const select = item => {
    const scroll = ref.current.getNativeScrollRef();
    const node = flash || legend ? scroll.getNativeScrollRef() : scroll;
    setResult(`hit=${item} y=${Math.round(stats.y)} dom=${Math.round(node.scrollTop)} max=${stats.max ?? '-'} live=${stats.live} peak=${stats.peak} reused=${stats.reused} events=${stats.events} visible=${stats.visible ?? '-'} pinned=${stats.pinned ?? '-'} raw=${stats.y}/${node.scrollTop}`);
  };
  const buttons = [
    ['Jump', () => ref.current.scrollToIndex({index: 5000, animated: false})],
    ['End', () => ref.current.scrollToEnd({animated: false})],
    ['Top', () => ref.current.scrollToOffset({offset: 0, animated: false})],
    ['Switch', change],
    ['Prepend', () => setRows([10000, 10001, ...data])],
    ['Screen', () => setActivity(activity === 0 ? 2 : activity - 1)],
    ['Animate', () => ref.current.scrollToOffset({offset: 48, animated: true})],
  ];
  const position = (index, viewPosition) => ref.current.scrollToIndex({index, viewPosition, viewOffset: 12, animated: false});
  if (sticky) {
    buttons[4] = ['Layer', () => setLayer(3)];
    buttons[0] = ['Push', () => ref.current.scrollToOffset({offset: 460, animated: false})];
    buttons[1] = ['Next', () => ref.current.scrollToOffset({offset: 576, animated: false})];
  }
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{fontSize: 17, height: 40}}>{`A ${name} ${result} prefs=${prefs} layer=${layer} screen=${activity}`}</Text>
    <View style={{height: 60, flexDirection: 'row'}}>
      {buttons.map(([label, action]) => <Pressable key={label} onPress={action} style={{width: 110, height: 50, backgroundColor: '#eeeeee'}}><Text>{label}</Text></Pressable>)}
    </View>
    <Screen activityState={activity} style={{height: 480, width: 760}}>
      <List ref={ref} data={rows} keyExtractor={keyExtractor}
        {...(sticky ? {stickyHeaderIndices: headers, stickyHeaderConfig: {zIndex: layer}, onChangeStickyIndex: index => {stats.pinned = index;}} : {})}
        maintainVisibleContentPosition={flash ? undefined : legend ? {data: true, size: true} : {minIndexForVisible: 0}}
        {...(flash ? {viewabilityConfig: viewability, onViewableItemsChanged: onVisible} : legend ? {estimatedItemSize: 48, recycleItems: true} : {
          getItemLayout: measured ? undefined : layout, windowSize: 5, viewabilityConfig: viewability, onViewableItemsChanged: onVisible,
          onScrollToIndexFailed: ({index, highestMeasuredFrameIndex, averageItemLength}) =>
            setResult(`unmeasured=${index} last=${highestMeasuredFrameIndex} average=${averageItemLength}`),
        })}
        onScroll={({nativeEvent: e}) => {
          stats.y = e.contentOffset.y;
          stats.max = Math.round(e.contentSize.height - e.layoutMeasurement.height);
        }} scrollEventThrottle={16}
        onScrollBeginDrag={() => {stats.events += 'B';}} onScrollEndDrag={({nativeEvent: e}) => {
          stats.events += 'E';
          stats.target = e.targetContentOffset.y;
          if (e.velocity.y === 0 && stats.target === e.contentOffset.y) stats.events += 'W';
          else if (!(e.velocity.y > 0 && stats.target > e.contentOffset.y)) stats.events += '!';
        }}
        onMomentumScrollBegin={() => {stats.events += 'M';}} onMomentumScrollEnd={({nativeEvent: e}) => {stats.events += e.contentOffset.y === 48 ? 'A' : Math.abs(stats.target - e.contentOffset.y) < 0.1 ? 'S' : '!';}}
        renderItem={({item}) => <Row item={item} stats={stats} select={select} variable={name.endsWith('Variable') || sticky} header={sticky && item % 10 === 0} />} />
    </Screen>
    <View style={{flexDirection: 'row'}}>
      <Pressable onPress={() => position(measured ? 7 : 5010, 0.5)} style={{width: 150, height: 20}}><Text>Center + offset</Text></Pressable>
      <Pressable onPress={() => position(5020, 1)} style={{width: 150, height: 20}}><Text>Bottom + offset</Text></Pressable>
    </View>
  </View>;
}
function Lists() {
  const [index, setIndex] = useState(0);
  return <Sample key={index} name={samples[index]} change={() => setIndex((index + 1) % samples.length)} />;
}
AppRegistry.registerComponent('Lists', () => Lists);
