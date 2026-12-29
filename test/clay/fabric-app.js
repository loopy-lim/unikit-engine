import React, {useEffect, useRef, useState} from 'react';
import {Animated, AppRegistry, Pressable, ScrollView, Text, TextInput, View} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {name} from './app.json';

function FabricProbe() {
  const [state, setState] = useState('launch');
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (global.HermesInternal && global.nativeFabricUIManager && global.RN$Bridgeless) {
      AsyncStorage.getItem('fabric-probe').then(value => setState(value || 'ready'));
    }
  }, []);
  const press = () => {
    const half = state === 'ready';
    Animated.timing(progress, {toValue: half ? 0.5 : 1, duration: 450, useNativeDriver: true}).start(({finished}) => {
      if (finished) setState(half ? 'half' : 'pressed');
    });
  };
  const edit = text => {
    if (text === '123') AsyncStorage.setItem('fabric-probe', 'saved').then(() => setState('saved'));
  };
  return <View style={{flex: 1, backgroundColor: '#ffffff', paddingTop: 40}}>
    <Pressable style={{height: 80, backgroundColor: {launch: '#aa0000', ready: '#135795', half: '#561378', pressed: '#139753', saved: '#573195'}[state]}} onPress={press}>
      <Text style={{fontSize: 20, color: '#ffffff'}}>{state}<Text style={{color: '#ffe600'}}> RN</Text></Text>
    </Pressable>
    <Animated.View style={{height: 40, backgroundColor: '#671234', opacity: progress}} />
    <View style={{height: 68}}>
      <TextInput onChangeText={edit} style={{height: 68, fontSize: 24, backgroundColor: '#aaaaaa'}} />
      <View pointerEvents="none" style={{position: 'absolute', right: 0, top: 0, height: 68, width: '35%', backgroundColor: '#738419'}} />
    </View>
    <ScrollView style={{flex: 1}}>
      <View style={{height: 260, backgroundColor: '#123456'}} />
      <View style={{height: 1800, backgroundColor: '#654321'}} />
    </ScrollView>
  </View>;
}
AppRegistry.registerComponent(name, () => FabricProbe);
