import React from 'react';
import {AppRegistry} from 'react-native';
import {useSharedValue} from 'react-native-reanimated';
import {WorkletShutdown} from './index';

function AnimatedShutdown({keepOnUI}) {
  const sequence = useSharedValue(0);
  return <WorkletShutdown sequence={sequence} keepOnUI={keepOnUI} />;
}
AppRegistry.registerComponent('AnimatedShutdown', () => AnimatedShutdown);
AppRegistry.registerComponent('HeldAnimatedShutdown', () => () => <AnimatedShutdown keepOnUI />);
