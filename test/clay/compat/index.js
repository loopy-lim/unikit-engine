import React, {useState} from 'react';
import {AppRegistry, Image, Pressable, ScrollView, Text, View} from 'react-native';
import {NavigationContainer} from '@react-navigation/native';
import {createNativeStackNavigator} from '@react-navigation/native-stack';
import {GestureHandlerRootView, GestureDetector, Gesture} from 'react-native-gesture-handler';
import Animated, {cancelAnimation, useAnimatedStyle, useSharedValue, withSpring, withTiming} from 'react-native-reanimated';
import {isUIRuntime, scheduleOnRN} from 'react-native-worklets';
import Svg, {Circle, G, Path, Rect} from 'react-native-svg';

const Stack = createNativeStackNavigator();
function done(name) { console.log('EVENT=' + name); }
function Home({navigation}) {
  const [active, setActive] = useState(false);
  const x = useSharedValue(0);
  const marker = useAnimatedStyle(() => ({transform: [{translateX: x.value}]}));
  const pan = Gesture.Pan().minDistance(5).onStart(() => cancelAnimation(x))
    .onUpdate(e => { x.value = e.translationX; })
    .onEnd(() => {
      x.value = withSpring(260, {overshootClamping: true}, finished => {
        if (finished && isUIRuntime()) scheduleOnRN(done, 'spring');
      });
    });
  const tap = Gesture.Tap().runOnJS(true).onEnd((_, ok) => { if (ok) setActive(true); });
  const swipe = Gesture.Pan().manualActivation(true)
    .onTouchesMove((e, manager) => {
      if (e.changedTouches[0].x > 120) manager.activate();
    })
    .onStart(() => { if (isUIRuntime()) scheduleOnRN(done, 'manual'); });
  const hold = Gesture.LongPress().minDuration(250).onStart(() => {
    if (isUIRuntime()) scheduleOnRN(done, 'hold');
  });
  return <View style={{flex: 1, backgroundColor: '#223344'}}>
    <GestureDetector gesture={tap}>
      <View style={{height: 80, backgroundColor: active ? '#009955' : '#aa2255'}} />
    </GestureDetector>
    <GestureDetector gesture={pan}>
      <View style={{height: 80, backgroundColor: '#114477'}}>
        <Animated.View style={[{width: 60, height: 80, backgroundColor: '#ffbb11'}, marker]} />
      </View>
    </GestureDetector>
    <GestureDetector gesture={hold}>
      <View style={{height: 60, backgroundColor: '#55aaaa'}} />
    </GestureDetector>
    <Pressable style={{height: 60, backgroundColor: '#663399'}} onPress={() => navigation.navigate('Details')} />
    <Svg width={240} height={80} viewBox="0 0 120 40">
      <Rect width={120} height={40} fill="#339966" />
      <G fill="#cc3355"><Circle cx={20} cy={20} r={12} /></G>
      <Path d="M50 10 L70 10 L70 30 L50 30 Z" fill="#1144cc" />
    </Svg>
    <Image source={require('./marker.jpg')} resizeMode="center"
      style={{position: 'absolute', left: 300, top: 300, width: 40, height: 40}} />
    <Text style={{fontFamily: 'MonoAlias', fontSize: 25, color: 'white'}}>iiiiiiiiii</Text>
    <Pressable style={{height: 60, backgroundColor: '#446622'}} onPress={() => {
      x.value = withTiming(500, {duration: 1200}, finished => {
        if (!finished && isUIRuntime()) scheduleOnRN(done, 'cancelled');
      });
    }} />
    <ScrollView style={{height: 100, flexGrow: 0}} onScrollBeginDrag={() => done('scroll')}>
      <GestureDetector gesture={swipe}>
        <View style={{height: 100, backgroundColor: '#889933'}} />
      </GestureDetector>
      <View style={{height: 180, backgroundColor: '#994411'}} />
    </ScrollView>
    <View style={{overflow: 'hidden', width: 120, height: 32}}>
      <Svg width={240} height={32} style={{marginLeft: -120}}>
        <Rect width={120} height={32} fill="#aa1111" />
        <Rect x={120} width={120} height={32} fill="#1122aa" />
      </Svg>
    </View>
  </View>;
}
function Details({navigation}) {
  return <Pressable style={{flex: 1, backgroundColor: '#0099ee'}} onPress={() => navigation.goBack()} />;
}
function App() {
  return <GestureHandlerRootView style={{flex: 1}}>
    <NavigationContainer>
      <Stack.Navigator screenOptions={{headerShown: false, animation: 'none'}}>
        <Stack.Screen name="Home" component={Home} />
        <Stack.Screen name="Details" component={Details} />
      </Stack.Navigator>
    </NavigationContainer>
  </GestureHandlerRootView>;
}
AppRegistry.registerComponent('Compat', () => App);
