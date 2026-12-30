import {NativeModules} from 'react-native';

export async function checkMediaPermissions() {
  const allowed = !!NativeModules.LocalPeerCall.mediaSource();
  return {cameraGranted: allowed, microphoneGranted: allowed, allGranted: allowed, blockedPermanently: false};
}

export const requestMediaPermissions = checkMediaPermissions;

export async function openAppSettings() {
  throw new Error('Select UNIKIT_PEER_SOURCE before starting the app');
}

export function usePermissions() {
  const granted = !!NativeModules.PeerCall.mediaSource();
  const status = granted ? 'granted' : 'denied';
  return {
    statuses: {camera: status, microphone: status, notifications: 'denied'},
    granted,
    async refresh() { return NativeModules.PeerCall.mediaSource(); },
    async request() { return granted; },
  };
}
