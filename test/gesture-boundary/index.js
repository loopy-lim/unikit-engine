import React, {useCallback, useMemo, useRef, useState} from 'react';
import {AppRegistry, Modal, Pressable, ScrollView, Text, View} from 'react-native';
import {Gesture, GestureDetector, GestureHandlerRootView, useTapGesture} from 'react-native-gesture-handler';

const box = (left, top, width, height, backgroundColor) => ({
  position: 'absolute', left, top, width, height, backgroundColor,
  alignItems: 'center', justifyContent: 'center',
});
const pad = (left, top, width, height, background, borderColor, transform) => ({
  ...box(left, top, width, height, background), borderWidth: 2, borderColor, transform,
});
const xy = e => `${Math.round(e.x)},${Math.round(e.y)}`;

function usePad(pan, threshold) {
  const [counts, set] = useState({begin: 0, ok: 0, finish: 0, position: pan ? '0,0/0,0' : '0,0'});
  const gesture = useMemo(() => {
    const handler = pan ? Gesture.Pan().minDistance(threshold) : Gesture.Tap().maxDistance(threshold);
    return handler.runOnJS(true)
      .onBegin(() => set(s => ({...s, begin: s.begin + 1})))
      .onEnd((e, success) => {
        const position = pan ? `${xy(e)}/${Math.round(e.translationX)},${Math.round(e.translationY)}` : xy(e);
        set(s => ({...s, ok: s.ok + Number(success), position}));
      })
      .onFinalize(() => set(s => ({...s, finish: s.finish + 1})));
  }, [pan, threshold]);
  return [gesture, `${counts.begin}/${counts.ok}/${counts.finish}@${counts.position}`];
}

function useTransformedTap() {
  const [counts, set] = useState({begin: 0, active: 0, end: 0, ok: 0, finish: 0, position: '0,0'});
  const gesture = useTapGesture({
    runOnJS: true, disableReanimated: true, maxDistance: 160, shouldCancelWhenOutside: true,
    onBegin: useCallback(() => set(s => ({...s, begin: s.begin + 1})), []),
    onActivate: useCallback(() => set(s => ({...s, active: s.active + 1})), []),
    onDeactivate: useCallback(e => {
      const position = xy(e);
      set(s => ({...s, end: s.end + 1, ok: s.ok + Number(!e.canceled), position}));
    }, []),
    onFinalize: useCallback(() => set(s => ({...s, finish: s.finish + 1})), []),
  });
  return [gesture, `${counts.begin}/${counts.active}/${counts.end}/${counts.ok}/${counts.finish}@${counts.position}`];
}

function Boundary() {
  const scroll = useRef(null);
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState(false);
  const [shift, setShift] = useState(0);
  const [tap, bt] = usePad(false, 12);
  const [pan, bp] = usePad(true, 12);
  const background = useMemo(() => Gesture.Simultaneous(tap, pan), [tap, pan]);
  const [modalTap, mt] = usePad(false, 20);
  const [modalPan, mp] = usePad(true, 8);
  const [modalV3, mv3] = useTransformedTap();
  const [dynamicV3, dv3] = useTransformedTap();
  return <GestureHandlerRootView style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{position: 'absolute', left: 20, top: 8, fontSize: 22, fontWeight: '700'}}>Boundary</Text>
    <Text style={{position: 'absolute', left: 20, top: 38, width: 760, fontSize: 13}}>
      {`A sy=${offset} open=${+open} shift=${shift} bt=${bt} bp=${bp} mt=${mt} mp=${mp} mv3=${mv3} dv3=${dv3}`}
    </Text>
    <Pressable style={box(20, 80, 100, 36, '#e2e8f0')} onPress={() => scroll.current.scrollTo({y: 120, animated: false})}>
      <Text>Scroll</Text>
    </Pressable>
    <Pressable style={box(140, 80, 120, 36, '#2563eb')} onPress={() => setOpen(true)}>
      <Text style={{color: 'white'}}>Open Modal</Text>
    </Pressable>
    <Pressable style={box(280, 80, 110, 36, '#7c3aed')} onPress={() => setShift(v => v ? 0 : 120)}>
      <Text style={{color: 'white'}}>Shift V3</Text>
    </Pressable>
    <ScrollView ref={scroll} scrollEventThrottle={16} onScroll={e => setOffset(Math.round(e.nativeEvent.contentOffset.y))}
      style={{position: 'absolute', left: 20, top: 130, width: 440, height: 420, backgroundColor: '#f1f5f9'}}
      contentContainerStyle={{height: 760}}>
      <GestureDetector gesture={background}>
        <View collapsable={false} style={pad(40, 160, 320, 240, '#dbeafe', '#2563eb',
          [{translateX: 40}, {translateY: 20}, {scale: 0.75}])}>
          <Text>Background</Text>
          <Modal visible={open} transparent animationType="none" onRequestClose={() => setOpen(false)}>
            <View style={{flex: 1, backgroundColor: 'rgba(15,23,42,0.45)'}} />
            <View style={pad(120, 180, 520, 320, '#fff7ed', '#ea580c')}>
              <Pressable style={box(380, 16, 120, 36, '#b91c1c')} onPress={() => setOpen(false)}>
                <Text style={{color: 'white'}}>Close Modal</Text>
              </Pressable>
              <GestureDetector gesture={modalTap}>
                <View style={pad(40, 60, 160, 100, '#bbf7d0', '#16a34a')}><Text>Modal Tap</Text></View>
              </GestureDetector>
              <GestureDetector gesture={modalPan}>
                <View style={pad(40, 180, 160, 100, '#bae6fd', '#0284c7')}><Text>Modal Pan</Text></View>
              </GestureDetector>
              <GestureDetector gesture={modalV3}>
                <View style={pad(240, 80, 120, 80, '#fef3c7', '#d97706', [{translateX: 60}, {scale: 0.75}])}>
                  <Text>Modal V3</Text>
                </View>
              </GestureDetector>
            </View>
          </Modal>
        </View>
      </GestureDetector>
    </ScrollView>
    <GestureDetector gesture={dynamicV3}>
      <View style={pad(500, 180, 120, 80, '#ede9fe', '#7c3aed', [{translateX: shift}, {scale: 0.75}])}>
        <Text>Dynamic V3</Text>
      </View>
    </GestureDetector>
  </GestureHandlerRootView>;
}

AppRegistry.registerComponent('BoundaryFixture', () => Boundary);
