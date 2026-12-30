import {NativeModules} from 'react-native';

export const generateRoomId = () => NativeModules.LocalPeerCall.roomCode();
export function isValidRoomId(value) {
  const length = value.trim().length;
  return length >= 4 && length <= 24;
}
