import React from 'react';
import {AppRegistry, Text, View} from 'react-native';

require('./MonoAlias.ttf');
function Fonts() {
  return <View style={{flex: 1, backgroundColor: 'white'}}>
    <Text style={{height: 60, fontSize: 24}}>A Fonts</Text>
    {[{}, {fontFamily: 'Not Installed'}, {fontFamily: 'Liberation Mono'}, {fontFamily: 'MonoAlias'},
      {fontFamily: 'Liberation Mono', fontWeight: 'bold'}, {fontFamily: 'Liberation Mono', fontStyle: 'italic'},
      {fontFamily: 'Nimbus Mono PS'}, {fontFamily: 'NimbusMonoPS-Regular'}, {fontFamily: 'AliasOTF'}]
      .map((style, i) => <Text key={i} style={{height: 60, fontSize: 36, color: '#000000', ...style}}>iiiiiiiiii</Text>)}
  </View>;
}
AppRegistry.registerComponent('Fonts', () => Fonts);
