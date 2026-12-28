import React from 'react';
import {Animated, AppRegistry, NativeModules, Text, TurboModuleRegistry} from 'react-native';

if (NativeModules.NativeProbe) {
  const native = TurboModuleRegistry.getEnforcing('NativeProbe');
  const adapter = TurboModuleRegistry.get('ProbeAdapter');
  if (native.pid() !== globalThis.process.pid) throw new Error('Node-API process mismatch');
  if (adapter && native.pid() === adapter.pid()) console.log('TYPESCRIPT_ADAPTER_OK');
  console.log('RN_NATIVE_PROBE_OK');
}

const db = TurboModuleRegistry.getEnforcing('RNCAsyncStorage');
db.multiGet(['city'], (error, rows) => {
  if (error) throw new Error('Storage read failed');
  console.log('STORED_CITY=' + rows[0][1]);
  db.multiSet([['city', '서울역 🚆']], failure => {
    if (failure) throw new Error('Storage write failed');
  });
});

function App() {
  const [value, setValue] = React.useState('Loading');
  const opacity = React.useRef(new Animated.Value(0)).current;
  React.useEffect(() => {
    const animation = Animated.timing(opacity, {duration: 160, toValue: 1, useNativeDriver: true});
    animation.start(({finished}) => { if (finished) console.log('NATIVE_FINISHED'); });
    return () => animation.stop();
  }, [opacity]);
  React.useEffect(() => {
    requestAnimationFrame(() => {
      globalThis.Bun.gc(true);
      setValue('Bun runtime');
    });
  }, []);
  React.useEffect(() => {
    if (value !== 'Loading') console.log('APP_LABEL=' + value);
  }, [value]);
  return <Animated.View style={{opacity}}><Text>{value}</Text></Animated.View>;
}
AppRegistry.registerComponent('BunProbe', () => App);
