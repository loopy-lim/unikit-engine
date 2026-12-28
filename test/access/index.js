import React, {useState} from 'react';
import {AppRegistry, Modal, Pressable, Text, TextInput, View} from 'react-native';
import ContextMenu from 'react-native-context-menu-view';

function Access() {
  const [hits, setHits] = useState(0);
  const [focused, setFocused] = useState(false);
  return <View style={{flex: 1, backgroundColor: 'white', padding: 20}}>
    <Text style={{fontSize: 24, height: 60}}>{`Access hits=${hits} focus=${Number(focused)}`}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel="Advance" onFocus={() => setFocused(true)}
      onPress={() => setHits(n => n+1)} style={{backgroundColor: '#2452a4', width: 200, height: 60}}>
      <Text style={{color: 'white'}}>Next</Text>
    </Pressable>
    <View accessible accessibilityRole="button" accessibilityLabel="Unavailable" accessibilityState={{disabled: true}} style={{height: 48}} />
    <View collapsable={false} accessibilityElementsHidden><Text>Hidden subtree</Text></View>
    <TextInput accessibilityLabel="Destination" defaultValue="Berlin" style={{width: 220, height: 48}} />
    <TextInput accessibilityLabel="Passcode" secureTextEntry defaultValue="privacyProbe" style={{width: 220, height: 48}} />
    {hits === 0 ? <Text accessibilityLabel="Original city">Berlin</Text> : <Text accessibilityLabel="New city">Seoul</Text>}
    <ContextMenu actions={[{title: 'Rename'}, {title: 'Locked', disabled: true}, {title: 'Archive'}]}
      onPress={({nativeEvent}) => setHits(nativeEvent.index === 2 ? 4 : 5)}
      style={{position: 'absolute', left: 250, top: 360, width: 150, height: 50}}>
      <Text>Actions</Text>
    </ContextMenu>
    <Modal visible={hits === 2} animationType="none" onRequestClose={() => setHits(3)}>
      <Pressable accessibilityRole="button" accessibilityLabel="Return to city" onPress={() => setHits(3)}
        style={{width: 200, height: 60}}><Text>Return</Text></Pressable>
    </Modal>
  </View>;
}
AppRegistry.registerComponent('Access', () => Access);
