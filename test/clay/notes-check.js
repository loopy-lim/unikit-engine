import React from 'react';
import {AppRegistry, Text, TurboModuleRegistry} from 'react-native';

const notes = TurboModuleRegistry.getEnforcing('Notes');
const data = JSON.stringify([{id: 'check', recordingPath: 'check.wav', title: 'Restored memo', transcript: 'Desktop storage', createdAt: 1}]);

async function save() {
  if (await notes.loadNotes() !== '[]') throw new Error('Unexpected initial notes');
  if (await notes.saveNotes(data) !== 'ok') throw new Error('Note write failed');
  let rejected = false;
  try {
    await notes.saveNotes('{');
  } catch {
    rejected = true;
  }
  if (!rejected || await notes.loadNotes() !== data) throw new Error('Invalid save replaced notes');
  return 'Notes saved';
}

function Check() {
  const [result, setResult] = React.useState('Saving');
  React.useEffect(() => { save().then(setResult, error => console.error(error)); }, []);
  return <Text style={{fontSize: 32, color: 'black'}}>{result}</Text>;
}

AppRegistry.registerComponent('VoiceNote', () => Check);
