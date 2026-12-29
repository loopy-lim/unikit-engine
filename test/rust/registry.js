import React from 'react';
import {AppRegistry, Text, TurboModuleRegistry} from 'react-native';
import specs from './specs.json';

const RN = require('react-native');
const inaccessible = {};
const keys = Object.getOwnPropertyNames(RN);
for (const key of keys) {
  try { void RN[key]; } catch (error) { inaccessible[key] = error.message; }
}
const modules = {};
for (const [name, methods] of Object.entries(specs)) {
  const module = TurboModuleRegistry.get(name);
  if (module == null) {
    modules[name] = null;
    continue;
  }
  const missing = {required: [], optional: []};
  for (const [method, optional] of Object.entries(methods)) {
    if (typeof module[method] !== 'function') missing[optional ? 'optional' : 'required'].push(method);
  }
  modules[name] = missing;
}
const report = JSON.stringify({exports: keys.length, inaccessible, modules});
function Registry() {
  return <Text>{report}</Text>;
}
AppRegistry.registerComponent('Registry', () => Registry);
