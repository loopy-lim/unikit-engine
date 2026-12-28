import React, {useRef, useState} from 'react';
import {AppRegistry, Platform, Pressable, Text, View} from 'react-native';
import {errorCodes, isErrorWithCode, isKnownType, pick, pickDirectory, saveDocuments, types} from '@react-native-documents/picker';

const buttons = ['Rejects', 'Single', 'Multi', 'Cancel', 'Busy', 'ExitOpen', 'Folder', 'Export'];
function valid(item, name, size, type, nativeType) {
  return item && item.name === name && item.size === size && item.type === type && item.nativeType === nativeType &&
    item.uri.startsWith('file:///') && item.uri.endsWith('/' + encodeURIComponent(name)) && item.hasRequestedType === true &&
    item.error === null && item.isVirtual === false && item.convertibleToMimeTypes === null && !('fileCopyUri' in item);
}

function Picker() {
  const [state, update] = useState({status: 'ready', seq: 0});
  const source = useRef(null);
  const report = status => update(prev => ({status, seq: prev.seq + 1}));
  async function run(button) {
    try {
      if (button === 'Rejects') {
        if (Platform.OS !== 'ios') { report('wrong-platform'); return; }
        for (const [kind, value] of [['extension', 'PDF'], ['mimeType', 'application/pdf'], ['UTType', types.pdf]]) {
          const info = isKnownType({kind, value});
          if (!info.isKnown || info.preferredFilenameExtension !== 'pdf' || info.mimeType !== 'application/pdf' || info.UTType !== types.pdf) {
            report('rejects-bad-type'); return;
          }
        }
        for (const value of ['com.example.unknown-uti', 'com.adobe.pdf\ud800x', 'com.adobe.pdf\0']) {
          const unknown = isKnownType({kind: 'UTType', value});
          if (unknown.isKnown || unknown.UTType !== null || unknown.mimeType !== null || unknown.preferredFilenameExtension !== null) {
            report('rejects-unknown'); return;
          }
        }
        for (const [request, expected] of [
          [() => pick(), 'UNSUPPORTED_MODE'],
          [() => pick({mode: 'open', type: ['com.example.unknown-uti']}), 'UNSUPPORTED_TYPE'],
          [() => pick({mode: 'open', type: 'public.item\ud800x'}), 'INVALID_OPTIONS'],
          [() => pick({mode: 'open', type: 'public.item\0'}), 'INVALID_OPTIONS'],
          [() => pick({mode: 'open', type: 'x'.repeat(257)}), 'INVALID_OPTIONS'],
          [() => pick({mode: 'open', allowVirtualFiles: true}), 'UNSUPPORTED_OPTION'],
          [() => pick({mode: 'open', requestLongTermAccess: true}), 'UNSUPPORTED_OPTION'],
          [() => pickDirectory({requestLongTermAccess: true}), 'UNSUPPORTED_OPTION'],
          [() => saveDocuments({sourceUris: []}), 'UNSUPPORTED_MODE'],
          [() => saveDocuments({sourceUris: [], copy: false}), 'UNSUPPORTED_MODE'],
          [() => saveDocuments({sourceUris: [], copy: 'true'}), 'UNSUPPORTED_MODE'],
          [() => saveDocuments(Object.assign(Object.create({copy: true}), {sourceUris: []})), 'UNSUPPORTED_MODE'],
          [() => saveDocuments({get copy() { throw Error(); }, sourceUris: []}), 'UNSUPPORTED_MODE'],
          [() => saveDocuments({copy: true, get sourceUris() { throw Error(); }}), 'INVALID_OPTIONS'],
          [() => saveDocuments({copy: true, sourceUris: Array(1)}), 'INVALID_OPTIONS'],
          [() => saveDocuments({copy: true, sourceUris: Object.defineProperty([], '0', {get() { throw Error(); }})}), 'INVALID_OPTIONS'],
          [() => saveDocuments({copy: true, sourceUris: ['file:///' + 'x'.repeat(16377)]}), 'INVALID_OPTIONS'],
          [() => saveDocuments({sourceUris: [], copy: true}), 'UNSUPPORTED_OPERATION'],
          [() => saveDocuments({sourceUris: ['a', 'b'], copy: true}), 'UNSUPPORTED_OPERATION'],
          [() => saveDocuments({sourceUris: ['file://remote/item'], copy: true}), 'INVALID_OPTIONS'],
          [() => saveDocuments({sourceUris: ['file:///\ud800x'], copy: true}), 'INVALID_OPTIONS'],
          [() => saveDocuments({sourceUris: ['file:///'], copy: true}), 'INVALID_DATA_RETURNED'],
        ]) {
          try { await request(); report('rejects-resolved'); return; }
          catch (error) { if (!isErrorWithCode(error) || error.code !== expected) throw error; }
        }
        report('rejects-ok');
      } else if (button === 'Export') {
        const files = await saveDocuments({sourceUris: [source.current], copy: true});
        console.log('Picker export reply');
        const [file] = files;
        if (files.length !== 1 || Object.keys(file).sort().join(',') !== 'error,name,uri') report('saved-bad');
        else if (file.uri === source.current && file.name === 'sample one.txt' && typeof file.error === 'string' &&
                 file.error.length > 0 && !file.error.includes('sample')) report('save-exists');
        else report(file.name === 'saved copy.txt' && file.error === null &&
          file.uri === source.current.replace(/sample%20one\.txt$/, 'saved%20copy.txt') ? 'saved' : 'saved-bad');
      } else if (button === 'Folder') {
        const item = await pickDirectory({requestLongTermAccess: false});
        report(Object.keys(item).length === 1 && item.uri.startsWith('file:///') && item.uri.endsWith('/%ED%95%9C%20folder') ? 'folder-ok' : 'folder-bad');
      } else {
        const multi = button === 'Multi';
        const type = multi ? [types.plainText, types.json] : button === 'Single' ? types.plainText : types.allFiles;
        const result = await pick({mode: 'open', type, allowMultiSelection: multi});
        const text = result.find(item => item.name === 'sample one.txt');
        const json = result.find(item => item.name === '한.json');
        const validText = valid(text, 'sample one.txt', 12, 'text/plain', 'public.plain-text');
        if (validText && button === 'Single') source.current = text.uri;
        if (multi) report(result.length === 2 && validText && valid(json, '한.json', 11, 'application/json', 'public.json') ? 'multi-ok' : 'multi-bad');
        else report(button === 'Single' && result.length === 1 && validText ? 'single-ok' : 'single-bad');
      }
    } catch (error) {
      if (button === 'Export') console.log('Picker export reply');
      const code = isErrorWithCode(error) ? error.code : 'UNKNOWN';
      if (code === errorCodes.OPERATION_CANCELED && button === 'Export') report('save-canceled');
      else if (code === errorCodes.OPERATION_CANCELED && button === 'Folder') report('folder-canceled');
      else if (code === errorCodes.OPERATION_CANCELED && button === 'Cancel') report('cancel-ok');
      else if (code === errorCodes.OPERATION_CANCELED && button === 'Busy') report('busy-first-canceled');
      else if (code === errorCodes.IN_PROGRESS && button === 'Busy') report('busy-ok');
      else if (code === errorCodes.IN_PROGRESS && button === 'Export') report('save-busy');
      else report(`${button.toLowerCase()}-err:${code}`);
    }
  }
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{height: 60, fontSize: 22}}>{`A Picker ${state.status} #${state.seq}`}</Text>
    {buttons.map((button, i) => <Pressable key={button} style={{height: 70, backgroundColor: i % 2 ? '#e2e8f0' : '#eef2f7'}} onPress={() => run(button)}>
      <Text>{button}</Text>
    </Pressable>)}
  </View>;
}
AppRegistry.registerComponent('Picker', () => Picker);
