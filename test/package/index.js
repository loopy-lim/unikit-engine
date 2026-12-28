import React, {useEffect, useState} from 'react';
import {AppRegistry, Image, Linking, Pressable, PushNotificationIOS, Text, View} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

function Packed() {
  const [label, setLabel] = useState('Loading');
  useEffect(() => {
    Promise.all([
      Linking.getInitialURL(),
      new Promise(resolve => PushNotificationIOS.checkPermissions(resolve)),
      AsyncStorage.getItem('visit'),
    ]).then(([url, permissions, visit]) => {
      if (url !== null || permissions.alert !== false || permissions.sound !== false || permissions.badge !== false ||
          ['FB_INITIAL_URL', 'FB_LINK_SCHEME', 'FB_ALLOW_NOTIFICATIONS', 'FB_METRO_ENTRY', 'FB_FONT',
           'UNIKIT_DESKTOP_XHR_LOOPBACK_PORT', 'UNIKIT_DESKTOP_WS_LOOPBACK_PORT', 'UNIKIT_DESKTOP_IMAGE_LOOPBACK_PORT',
           'UNIKIT_DESKTOP_TRACE_FIXTURE', 'BUN_JSC_useAOT', 'NODE_OPTIONS', 'LD_LIBRARY_PATH'].some(key => process.env[key] !== undefined)) {
        throw new Error('Unexpected access');
      }
      setLabel(visit === 'saved' ? 'Welcome back' : 'First launch');
    });
  }, []);
  return <View style={{flex: 1, backgroundColor: 'white', padding: 40}}>
    <Text style={{fontSize: 32, height: 64}}>{label}</Text>
    <Pressable onPress={async () => {
      await AsyncStorage.setItem('visit', 'saved');
      setLabel('Visit saved');
    }} style={{width: 240, height: 96, backgroundColor: '#204e94', justifyContent: 'center'}}>
      <Text style={{fontSize: 28, color: 'white', textAlign: 'center'}}>Save visit</Text>
    </Pressable>
    <Image source={require('./badge.png')} style={{width: 160, height: 80, marginTop: 24}} />
    <Text style={{fontFamily: 'PackMono', fontSize: 28, height: 50}}>iiiiiiiiiiii</Text>
  </View>;
}

AppRegistry.registerComponent('Packed', () => Packed);
