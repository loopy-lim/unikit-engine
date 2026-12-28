import React, {useState} from 'react';
import {AppRegistry, Pressable, Text, View} from 'react-native';
import DocumentPicker from 'react-native-document-picker';

async function expectReject(label, fn, expectedCode) {
  try {
    await fn();
    return `${label}:resolved`;
  } catch (err) {
    if (!err || typeof err !== 'object' || err.code !== expectedCode)
      return `${label}:code=${err && err.code}`;
    if (DocumentPicker.isCancel(err) || DocumentPicker.isInProgress(err))
      return `${label}:misclassified`;
    return null;
  }
}

function Picker() {
  const [state, setState] = useState({status: 'ready', seq: 0});
  const report = status => setState(prev => ({status, seq: prev.seq + 1}));

  const runRejects = async () => {
    const checks = [
      ['import', () => DocumentPicker.pickSingle({mode: 'import'}), 'UNSUPPORTED_MODE'],
      ['defaultMode', () => DocumentPicker.pickSingle(), 'UNSUPPORTED_MODE'],
      ['copyCache', () => DocumentPicker.pickSingle({mode: 'open', copyTo: 'cachesDirectory'}), 'UNSUPPORTED_OPTION'],
      ['copyDoc', () => DocumentPicker.pickSingle({mode: 'open', copyTo: 'documentDirectory'}), 'UNSUPPORTED_OPTION'],
      ['release', () => DocumentPicker.releaseSecureAccess(['file:///tmp/example.txt']), 'UNSUPPORTED_OPERATION'],
      ['mixedFolder', () => DocumentPicker.pick({mode: 'open', type: ['public.folder', DocumentPicker.types.plainText]}), 'UNSUPPORTED_OPERATION'],
      ['multiFolder', () => DocumentPicker.pick({mode: 'open', type: ['public.folder'], allowMultiSelection: true}), 'UNSUPPORTED_OPERATION'],
      ['unknownType', () => DocumentPicker.pickSingle({mode: 'open', type: ['com.example.unknown-uti']}), 'UNSUPPORTED_TYPE'],
    ];
    for (const [label, fn, code] of checks) {
      const failure = await expectReject(label, fn, code);
      if (failure) {
        report(`rejects-fail:${failure}`);
        return;
      }
    }
    report('rejects-ok');
  };

  const runSingle = () => {
    DocumentPicker.pickSingle({
      mode: 'open',
      type: [DocumentPicker.types.plainText],
    }).then(
      item => {
        const valid =
          item &&
          !Array.isArray(item) &&
          typeof item.uri === 'string' &&
          item.uri.startsWith('file:///') &&
          item.uri.endsWith('/sample%20one.txt') &&
          item.name === 'sample one.txt' &&
          item.size === 12 &&
          item.type === 'text/plain' &&
          item.fileCopyUri === null &&
          item.copyError === undefined;
        report(valid ? 'single-ok' : 'single-bad');
      },
      err => report(`single-err:${err && err.code}`),
    );
  };

  const runMulti = () => {
    DocumentPicker.pick({
      mode: 'open',
      allowMultiSelection: true,
      type: [DocumentPicker.types.plainText, 'application/json'],
    }).then(
      items => {
        if (!Array.isArray(items) || items.length !== 2) {
          report(`multi-bad:len=${Array.isArray(items) ? items.length : -1}`);
          return;
        }
        const txt = items.find(i => i && i.name === 'sample one.txt');
        const json = items.find(i => i && i.name === '한.json');
        const valid =
          Boolean(txt && json) &&
          txt.uri.startsWith('file:///') &&
          txt.uri.endsWith('/sample%20one.txt') &&
          txt.size === 12 &&
          txt.type === 'text/plain' &&
          txt.fileCopyUri === null &&
          json.uri.startsWith('file:///') &&
          json.uri.endsWith('/%ED%95%9C.json') &&
          json.size === 11 &&
          json.type === 'application/json' &&
          json.fileCopyUri === null;
        report(valid ? 'multi-ok' : 'multi-bad:fields');
      },
      err => report(`multi-err:${err && err.code}`),
    );
  };

  const runCancel = () => {
    DocumentPicker.pickSingle({
      mode: 'open',
      type: [DocumentPicker.types.allFiles],
    }).then(
      () => report('cancel-unexpected'),
      err =>
        report(
          DocumentPicker.isCancel(err) && err.code === 'DOCUMENT_PICKER_CANCELED'
            ? 'cancel-ok'
            : `cancel-bad:${err && err.code}`,
        ),
    );
  };

  const runBusy = () => {
    DocumentPicker.pickSingle({
      mode: 'open',
      type: [DocumentPicker.types.plainText],
    }).then(
      () => report('busy-unexpected'),
      err => {
        if (DocumentPicker.isInProgress(err) && err.code === 'ASYNC_OP_IN_PROGRESS')
          report('busy-ok');
        else if (DocumentPicker.isCancel(err) && err.code === 'DOCUMENT_PICKER_CANCELED')
          report('busy-first-canceled');
        else
          report(`busy-bad:${err && err.code}`);
      },
    );
  };

  const runFolder = () => {
    DocumentPicker.pickDirectory().then(
      item => report(item && Object.keys(item).length === 1 && typeof item.uri === 'string' &&
        item.uri.startsWith('file:///') && item.uri.endsWith('/%ED%95%9C%20folder') ? 'folder-ok' : 'folder-bad'),
      err => report(DocumentPicker.isCancel(err) ? 'folder-canceled' : `folder-err:${err && err.code}`),
    );
  };

  const runOpenAtExit = () => {
    DocumentPicker.pickSingle({
      mode: 'open',
      type: [DocumentPicker.types.allFiles],
    }).then(
      () => report('exit-unexpected'),
      () => report('exit-rejected'),
    );
  };

  return (
    <View style={{flex: 1, backgroundColor: 'white'}}>
      <Text style={{height: 60, fontSize: 22}}>{`A Picker ${state.status} #${state.seq}`}</Text>
      <Pressable style={{height: 70, backgroundColor: '#eef2f7'}} onPress={runRejects}>
        <Text>Rejects</Text>
      </Pressable>
      <Pressable style={{height: 70, backgroundColor: '#e2e8f0'}} onPress={runSingle}>
        <Text>Single</Text>
      </Pressable>
      <Pressable style={{height: 70, backgroundColor: '#eef2f7'}} onPress={runMulti}>
        <Text>Multi</Text>
      </Pressable>
      <Pressable style={{height: 70, backgroundColor: '#e2e8f0'}} onPress={runCancel}>
        <Text>Cancel</Text>
      </Pressable>
      <Pressable style={{height: 70, backgroundColor: '#eef2f7'}} onPress={runBusy}>
        <Text>Busy</Text>
      </Pressable>
      <Pressable style={{height: 70, backgroundColor: '#e2e8f0'}} onPress={runOpenAtExit}>
        <Text>ExitOpen</Text>
      </Pressable>
      <Pressable style={{height: 70, backgroundColor: '#eef2f7'}} onPress={runFolder}>
        <Text>Folder</Text>
      </Pressable>
    </View>
  );
}

AppRegistry.registerComponent('Picker', () => Picker);
