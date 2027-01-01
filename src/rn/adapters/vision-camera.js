import React, {forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useState} from 'react';
import {Image, NativeModules, Text, View} from 'react-native';

function cameraBridge() {
  const mod = NativeModules?.UniKitCamera ?? globalThis.nativeModuleProxy?.UniKitCamera;
  if (!mod) throw new Error('UniKitCamera Swift bridge is unavailable on this host');
  return mod;
}

export const Camera = forwardRef(function Camera(
  {device, isActive = false, photo = false, style, onInitialized, onError, ...props},
  ref,
) {
  const [previewUri, setPreviewUri] = useState(null);

  useEffect(() => {
    onInitialized?.();
  }, [onInitialized]);

  const takePhoto = useCallback(async (options = {}) => {
    const result = await cameraBridge().capturePhoto({
      ...(device?.id ? {deviceId: device.id} : {}),
      ...(device?.position ? {position: device.position} : {}),
      ...options,
    });
    if (result?.dataUri) setPreviewUri(result.dataUri);
    return result;
  }, [device?.id, device?.position]);

  useImperativeHandle(ref, () => ({takePhoto}), [takePhoto]);

  return (
    <View {...props} style={[{backgroundColor: '#111', alignItems: 'center', justifyContent: 'center'}, style]}>
      {previewUri ? (
        <Image source={{uri: previewUri}} resizeMode="cover" style={{width: '100%', height: '100%'}} />
      ) : (
        <Text style={{color: '#ccc', fontSize: 13}}>
          {device ? `Camera: ${device.name}${isActive ? '' : ' (inactive)'}` : 'No camera device selected'}
        </Text>
      )}
    </View>
  );
});

Camera.getCameraPermissionStatus = () => cameraBridge().getCameraPermissionStatus({});
Camera.requestCameraPermission = async () => cameraBridge().requestCameraPermission({});
Camera.getAvailableCameraDevices = () => cameraBridge().getAvailableCameraDevices({});

export function useCameraDevices() {
  const [devices, setDevices] = useState(() => {
    try { return Camera.getAvailableCameraDevices(); } catch { return []; }
  });
  useEffect(() => {
    try { setDevices(Camera.getAvailableCameraDevices()); } catch {}
  }, []);
  return devices;
}

export function useCameraDevice(position) {
  const devices = useCameraDevices();
  return useMemo(() => {
    if (!devices.length) return undefined;
    if (!position) return devices[0];
    return devices.find(d => d.position === position) ?? devices[0];
  }, [devices, position]);
}

export function useCameraPermission() {
  const [hasPermission, setHasPermission] = useState(() => {
    try { return Camera.getCameraPermissionStatus() === 'granted'; } catch { return false; }
  });
  const requestPermission = useCallback(async () => {
    const status = await Camera.requestCameraPermission();
    const granted = status === 'granted';
    setHasPermission(granted);
    return granted;
  }, []);
  return {hasPermission, requestPermission};
}

export default {Camera, useCameraDevice, useCameraDevices, useCameraPermission};
