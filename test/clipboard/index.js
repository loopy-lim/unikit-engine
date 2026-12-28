import React, {useState} from 'react';
import {AppRegistry, Clipboard as Legacy, Pressable, Text, View} from 'react-native';
import Clipboard, {useClipboard} from '@react-native-clipboard/clipboard';

const LIMIT = 1048576;
const MARK = 'UNIKIT-CLIP-EDGE';
const EXACT = MARK + '🙂'.repeat((LIMIT - MARK.length) / 4);

function Exchange() {
  const [state, setState] = useState({status: 'start', seq: 0});
  const [clip, setClip] = useClipboard();
  const report = status => setState(previous => ({status, seq: previous.seq + 1}));
  const check = (expected, status) => Clipboard.getString().then(
    text => report(text === expected ? status : 'mismatch'),
    () => report('rejected'),
  );
  const stall = () => {
    report('stall pending');
    let ticks = 0;
    let done = false;
    let guard = 0;
    const beat = setInterval(() => {
      if (++ticks === 1) report('stall timer');
    }, 100);
    const finish = outcome => {
      if (done) return;
      done = true;
      clearInterval(beat);
      clearTimeout(guard);
      report(ticks ? `stall timer>${outcome} ticks=${ticks}` : `stall ${outcome}`);
    };
    guard = setTimeout(() => finish('pending'), 2500);
    Clipboard.getString().then(() => finish('resolve'), () => finish('reject'));
  };
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{height: 60, fontSize: 24}}>{`Clipboard ${state.status} hook=${Number(clip === '한글😀\nline 2')} #${state.seq}`}</Text>
    <Pressable style={{height: 70}} onPress={() => {
      setClip('한글😀\nline 2');
      check('한글😀\nline 2', 'sent');
    }}><Text>Send</Text></Pressable>
    <Pressable style={{height: 70}} onPress={() => check('가나다🙂', 'received')}><Text>Read</Text></Pressable>
    <Pressable style={{height: 70}} onPress={() => {
      try {
        Clipboard.setString('x'.repeat(LIMIT + 1));
        report('accepted');
      } catch {
        check('가나다🙂', 'unchanged');
      }
    }}><Text>Reject oversized input</Text></Pressable>
    <Pressable style={{height: 70}} onPress={() => {
      Clipboard.setString('');
      check('', 'empty');
    }}><Text>Reset</Text></Pressable>
    <Pressable style={{height: 70}} onPress={async () => {
      Clipboard.setString('legacy');
      const legacy = await Legacy.getString().catch(() => null);
      if (legacy !== 'legacy') return report(legacy === null ? 'rejected' : 'mismatch');
      Legacy.setString('shared');
      check('shared', 'interoperable');
    }}><Text>Legacy</Text></Pressable>
    <Pressable style={{height: 70}} onPress={() => Clipboard.getString().then(
      text => report(text === EXACT ? 'limit-exact' : `limit-other(${text.length})`),
      () => report('limit-rejected'),
    )}><Text>Limit</Text></Pressable>
    <Pressable style={{height: 70}} onPress={stall}><Text>Stall</Text></Pressable>
    <View style={{flexDirection: 'row', height: 50}}>
      <Pressable style={{width: 200}} onPress={() => Clipboard.getString().then(
        value => report(value === 'éé' ? 'latin' : value === '한' ? 'utf8' : 'mismatch'),
        () => report('invalid'),
      )}><Text>Selection</Text></Pressable>
      <Pressable style={{width: 200}} onPress={() => {
        for (let i = 0; i < 9; ++i) {
          const api = i === 8 && !__DEV__ ? Legacy : Clipboard;
          api.getString().then(() => report('unexpected'), () => report(`rejected-${i + 1}`));
        }
      }}><Text>Queue</Text></Pressable>
    </View>
  </View>;
}
AppRegistry.registerComponent('Exchange', () => Exchange);
