import React, {useState} from 'react';
import {AppRegistry, Image, LayoutAnimation, Pressable, ScrollView, Text, View} from 'react-native';
import {NavigationContainer} from '@react-navigation/native';
import {createNativeStackNavigator} from '@react-navigation/native-stack';
import {GestureHandlerRootView, GestureDetector, Gesture} from 'react-native-gesture-handler';
import Animated, {cancelAnimation, useAnimatedStyle, useSharedValue, withSpring, withTiming} from 'react-native-reanimated';
import {isUIRuntime, scheduleOnRN} from 'react-native-worklets';
import Svg, {Circle, ClipPath, Defs, G, LinearGradient, Path, Pattern, Polygon, RadialGradient, Rect, Stop, Symbol as SvgSymbol, Use, Image as SvgImage, Text as SvgText, TSpan, Mask} from 'react-native-svg';

const Stack = createNativeStackNavigator();
function done(name) { console.log('EVENT=' + name); }
function Home({navigation}) {
  const [active, setActive] = useState(false);
  const [grown, setGrown] = useState(false);
  React.useEffect(() => {
    const timer = setTimeout(() => {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut, () => console.log('EVENT=layout'));
      setGrown(true);
    }, 250);
    return () => clearTimeout(timer);
  }, []);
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
  const openDetails = () => navigation.navigate('Details');
  const open = Gesture.Tap().onEnd((_, ok) => {
    if (ok && isUIRuntime() && x.value > 0 && x.value < 260) scheduleOnRN(openDetails);
  });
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
    <GestureDetector gesture={open}>
      <View style={{height: 60, backgroundColor: '#663399'}} />
    </GestureDetector>
    <Svg width={240} height={80} viewBox="0 0 120 40">
      <Rect width={120} height={40} fill="#339966" />
      <G fill="#cc3355"><Circle cx={20} cy={20} r={12} /></G>
      <Path d="M50 10 L70 10 L70 30 L50 30 Z" fill="#1144cc" />
    </Svg>
    <Svg width={260} height={60} style={{position: 'absolute', left: 380, top: 290}}>
      <Defs>
        <LinearGradient id="line" x1="0%" y1="0%" x2="100%" y2="0%">
          <Stop offset="0%" stopColor="#ff0000" /><Stop offset="100%" stopColor="#0000ff" />
        </LinearGradient>
        <RadialGradient id="spot" rx="50%" ry="25%">
          <Stop offset="0%" stopColor="#00ff00" /><Stop offset="100%" stopColor="#000000" />
        </RadialGradient>
        <RadialGradient id="flat" r="0">
          <Stop offset="0%" stopColor="#00ff00" /><Stop offset="100%" stopColor="#cf1055" />
        </RadialGradient>
      </Defs>
      <Rect width={120} height={60} fill="url(#line)" />
      <Rect x={120} width={120} height={60} fill="url(#spot)" />
      <Rect x={240} width={20} height={60} fill="url(#flat)" />
    </Svg>
    <View style={{position: 'absolute', left: 700, top: 540, width: grown ? 40 : 20, height: 20, backgroundColor: '#22ccee'}} />
    <Image source={{uri: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAIAAADZSiLoAAAAFUlEQVR4nGP4z8DA8J8BRDLAmXAGAImUCPhn5msAAAAAAElFTkSuQmCC'}}
      capInsets={{top: 1, left: 1, bottom: 1, right: 1}}
      style={{position: 'absolute', left: 520, top: 440, width: 70, height: 70, zIndex: 100}} />
    <Image source={require('./marker.webp')} style={{position: 'absolute', left: 650, top: 300, width: 40, height: 30}} />
    <Image source={require('./marker.jpg')} resizeMode="center"
      style={{position: 'absolute', left: 300, top: 300, width: 40, height: 40}} />
    <Text style={{fontFamily: 'MonoAlias', fontSize: 25, color: 'white'}}>iiiiiiiiii</Text>
    <Pressable style={{height: 60, backgroundColor: '#446622'}} onPress={() => {
      x.value = withTiming(x.value === 0 ? 500 : 0, {duration: 1200}, finished => {
        if (isUIRuntime()) scheduleOnRN(done, finished ? 'returned' : 'cancelled');
      });
    }} />
    <ScrollView style={{height: 100, flexGrow: 0}} onScrollBeginDrag={() => done('scroll')}>
      <GestureDetector gesture={swipe}>
        <View style={{height: 100, backgroundColor: '#889933'}} />
      </GestureDetector>
      <View style={{height: 180, backgroundColor: '#994411'}} />
    </ScrollView>
    <Svg width={360} height={200} style={{position: 'absolute', left: 380, top: 60}}>
      <Defs>
        <ClipPath id="clip"><Circle cx={30} cy={30} r={20} /></ClipPath>
        <Path id="tri" d="M70 20 L100 20 L85 50 Z" fill="#00ff00" />
        <Pattern id="pat" x={0} y={0} width={10} height={10} patternUnits="userSpaceOnUse">
          <Rect width={5} height={5} fill="#00ffff" />
        </Pattern>
        <Mask id="mask" x={0} y={0} width={360} height={200} maskUnits="userSpaceOnUse" maskContentUnits="userSpaceOnUse">
          <Rect x={200} y={80} width={20} height={20} fill="white" />
        </Mask>
        <SvgSymbol id="sym"><Rect width={10} height={10} fill="#3399ff" /></SvgSymbol>
      </Defs>
      <Rect width={60} height={60} fill="#ff0000" clipPath="url(#clip)" />
      <Use href="#tri" />
      <SvgText x={150} y={40} fill="#ffff00" fontSize={22}>Hi</SvgText>
      <SvgText x={150} y={70} fontSize={22}><TSpan fill="#ff00ff">A</TSpan></SvgText>
      <Rect x={150} y={80} width={40} height={40} fill="url(#pat)" />
      <Rect x={200} y={80} width={40} height={40} fill="#ff8800" mask="url(#mask)" />
      <SvgImage x={260} y={80} width={30} height={30}
        href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC" />
      <Use href="#sym" x={260} y={130} width={20} height={20} />
      <Polygon points="320,10 350,10 335,40" fill="#ffffff" />
    </Svg>    <View style={{overflow: 'hidden', width: 120, height: 32}}>
      <Svg width={240} height={32} style={{marginLeft: -120}}>
        <Rect width={120} height={32} fill="#aa1111" />
        <Rect x={120} width={120} height={32} fill="#1122aa" />
      </Svg>
    </View>
  </View>;
}
function Details({navigation}) {
  return <Pressable style={{flex: 1, backgroundColor: '#0099ee'}} onPress={() => navigation.navigate('Custom')} />;
}
function leftAction() {
  return <Pressable onPress={() => console.log('EVENT=left')} style={{width: 40, height: 28, backgroundColor: '#ba3311'}} />;
}
function customHeader({navigation}) {
  return <Pressable style={{height: 64, backgroundColor: '#dd6622'}} onPress={() => navigation.goBack()} />;
}
function App() {
  return <GestureHandlerRootView style={{flex: 1}}>
    <NavigationContainer>
      <Stack.Navigator screenOptions={{animation: 'none'}}>
        <Stack.Screen name="Home" component={Home} options={{headerShown: false}} />
        <Stack.Screen name="Details" component={Details} options={{headerTintColor: '#6622aa', headerBackVisible: true, headerLeft: leftAction}} />
        <Stack.Screen name="Custom" component={Details} options={{header: customHeader}} />
      </Stack.Navigator>
    </NavigationContainer>
  </GestureHandlerRootView>;
}
AppRegistry.registerComponent('Compat', () => App);
