module.exports = invoke => {
  const event = 'netInfo.networkStatusDidChange';
  let listeners = 0;
  let timer;
  let last;
  const read = requested => {
    const {kind, address} = invoke('linuxNetworkLink', {requested: requested ?? ''});
    if (kind === 'none') return {type: kind, isConnected: false, isInternetReachable: false, details: null};
    const details = {isConnectionExpensive: true};
    if (kind === 'ethernet' || kind === 'wifi') Object.assign(details, {ipAddress: address, subnet: null});
    if (kind === 'wifi') Object.assign(details, {ssid: null, bssid: null, strength: null, frequency: null,
      linkSpeed: null, rxLinkSpeed: null, txLinkSpeed: null});
    return {type: kind, isConnected: true, details};
  };
  const poll = () => {
    let state;
    try { state = read(); }
    catch { state = {type: 'unknown', isConnected: null, details: null}; }
    const key = JSON.stringify(state);
    if (last === key) return;
    last = key;
    require('react-native').DeviceEventEmitter.emit(event, state);
  };
  return {
    configure(options) {
      if (options?.shouldFetchWiFiSSID) throw new Error('Wi-Fi SSID lookup is not supported on Linux');
    },
    async getCurrentState(requested) {
      const state = read(requested);
      if (!requested && last !== JSON.stringify(state)) last = undefined;
      return state;
    },
    addListener(name) {
      if (name !== event) throw new Error(`Unknown network event: ${name}`);
      if (++listeners === 1) {
        last = undefined;
        timer = setInterval(poll, 1000);
      }
    },
    removeListeners(count) {
      listeners = Math.max(0, listeners - count);
      if (!listeners) clearInterval(timer);
    },
  };
};
