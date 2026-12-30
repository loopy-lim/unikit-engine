import React, {useEffect, useState} from 'react';
import {Image, NativeModules, View} from 'react-native';

export function PeerCallVideoView({stream, streamType, mirror, scaleType, scalingType, style}) {
  const [uri, setUri] = useState(null);
  const source = stream ?? streamType ?? 'remote';
  useEffect(() => {
    const peer = NativeModules.PeerCall ?? NativeModules.LocalPeerCall;
    const tick = () => setUri(peer.frame(source));
    tick();
    const timer = setInterval(tick, 200);
    return () => clearInterval(timer);
  }, [source]);
  return React.createElement(View, {style}, uri && React.createElement(Image, {
    source: {uri},
    resizeMode: scaleType ?? (scalingType === 'fit' ? 'contain' : 'cover'),
    style: {width: '100%', height: '100%', transform: mirror ? [{scaleX: -1}] : []},
  }));
}

export default PeerCallVideoView;
