import React, {useEffect, useState} from 'react';
import {ActionSheetIOS, Alert, AppRegistry, DevMenu, DevSettings, Pressable, Text, TurboModuleRegistry, View} from 'react-native';

function Development() {
  const [count, update] = useState(0);
  const [ready, setReady] = useState('loading');
  useEffect(() => {
    try {
      if (typeof DevMenu.show !== 'function' || '__unikitMetroNotice' in globalThis) throw Error();
      if (!__DEV__) {
        process.env.FB_METRO_ENTRY = '1';
        const native = TurboModuleRegistry.getEnforcing('DevMenu');
        native.show();
        native.reload();
        DevSettings.reload();
      }
      DevSettings.addMenuItem('Increment', () => update(n => n + 100));
      DevSettings.addMenuItem('Increment', () => update(n => n + 1));
      DevSettings.addMenuItem('Add ten', () => update(n => n + 10));
      setReady(__DEV__ ? 'active' : 'production');
    } catch {
      setReady('missing');
    }
  }, []);
  function more() {
    let rejected = 0;
    function invalid(title) {
      try { DevSettings.addMenuItem(title, () => update(() => -1)); } catch { rejected++; }
    }
    for (const title of ['', 'bad\nname', 'bad\0name', 'bad\ud800', '한'.repeat(334)]) invalid(title);
    for (let i = 3; i <= 12; i++) {
      DevSettings.addMenuItem(`Add ${i}`, () => update(n => n + i));
    }
    invalid('Overflow');
    if (rejected !== 6) setReady('invalid');
    DevMenu.show();
  }
  function button(label, onPress) {
    return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
        style={{height: 80, backgroundColor: '#d4e8fb', marginTop: 10}}>
      <Text style={{fontSize: 26, margin: 18}}>{label}</Text>
    </Pressable>;
  }
  return <View style={{flex: 1}}>
    <Text style={{fontSize: 26, height: 60}}>{`A Developer ${ready} count=${count}`}</Text>
    {button('Open menu', () => DevMenu.show())}
    {button('Repeat request', () => { DevMenu.show(); DevMenu.show(); ActionSheetIOS.dismissActionSheet(); })}
    {button('Open alert', () => { Alert.alert('Confirm', 'Check focus'); DevMenu.show(); })}
    {button('Count', () => update(n => n + 5))}
    {button('More items', more)}
  </View>;
}

AppRegistry.registerComponent('Development', () => Development);
