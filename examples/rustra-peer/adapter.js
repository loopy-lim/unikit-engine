const names = {
  serverState: 'onServerStateChanged', hostFound: 'onPeerDiscovered', hostLost: 'onPeerLost',
  connectionState: 'onConnectionStateChanged', callState: 'onCallStateChanged', incomingCall: 'onIncomingCall',
  remoteMedia: 'onRemoteMediaStateChanged', network: 'onNetworkStatusChanged', error: 'onError',
};

module.exports = (invoke, local) => {
  const run = (operation, port = 0, room = '', name = '') => JSON.parse(invoke('linuxPeer', {operation, port, room, name}).json);
  const [ip, remoteIp] = run('endpoints');
  const device = run('source') === 'test' ? 'Linux test pattern' : 'Linux';
  const listeners = new Map();
  const api = {};
  if (local) {
    for (const [key, name] of Object.entries(names)) {
      const callbacks = new Set();
      listeners.set(key, callbacks);
      api[name] = callback => {
        callbacks.add(callback);
        return {remove: () => callbacks.delete(callback)};
      };
    }
  }
  let count = 0;
  function emit(key, data) {
    if (local) listeners.get(key)?.forEach(callback => callback(data));
    else if (count) require('react-native').DeviceEventEmitter.emit(`PeerCall:${key}`, data);
  }
  let timer, discovery, server, target, peer, preview = false;
  let connection = 'idle', call = 'idle', hosts = new Map();
  const initialMedia = () => ({mic: true, camera: true, facing: 'front', remoteVideo: false});
  let media = initialMedia();
  function connect(state, reason = '') {
    connection = state;
    emit('connectionState', {state, reason, peerName: peer?.deviceName ?? '', peerIp: peer ? remoteIp : '',
      port: peer?.port ?? 0, roomId: peer?.roomId ?? server?.roomId ?? '', reconnectAttempt: 0});
  }
  function change(state) {
    call = state;
    emit('callState', {state: local ? state : ({calling: 'ringing', active: 'connected'})[state] ?? state,
      peerName: peer?.deviceName ?? '', reason: '', iceState: state === 'active' ? 'CONNECTED' : 'NEW'});
  }
  function end(rejected = false) {
    media = initialMedia();
    preview = false;
    if (local) change(rejected ? 'rejected' : 'ended');
    else emit(rejected ? 'callRejected' : 'callEnded', {reason: rejected ? 'declined' : 'ended'});
    call = 'idle';
  }
  function updateTimer() {
    const active = server || preview || ['connecting', 'connected'].includes(connection);
    if (active && !timer) timer = setInterval(poll, 20);
    if (!active && timer) { clearInterval(timer); timer = null; }
  }
  function failure(message) {
    connect(local ? 'error' : 'failed', message);
    emit('error', {code: 'connect_failed', message, recoverable: true});
    updateTimer();
  }
  function poll() {
    for (const [key, value] of run('poll')) {
      switch (key) {
        case 'connected': peer = value; connect('connected'); break;
        case 'disconnected':
          if (call !== 'idle') end();
          peer = null; preview = false;
          if (connection === 'connecting') failure(value);
          else { connect('disconnected', value); updateTimer(); }
          break;
        case 'incoming':
          call = 'incoming';
          emit('incomingCall', {peerName: peer.deviceName, callerName: peer.deviceName, roomId: peer.roomId, ip: remoteIp, callerIp: remoteIp});
          break;
        case 'accepted': emit('callAccepted', {}); change('connecting'); break;
        case 'active': change('active'); break;
        case 'rejected': end(true); break;
        case 'ended': end(); break;
        case 'video': media.remoteVideo = true; emit('mediaState', {...media}); break;
        case 'media': media.remoteVideo = value.isCameraEnabled; emit('remoteMedia', value); emit('mediaState', {...media}); break;
      }
    }
  }
  function scan() {
    const next = new Map(run('discover').map(info => [info.serviceName, {...info, name: info.serviceName}]));
    for (const [name, info] of hosts) if (!next.has(name)) emit('hostLost', info);
    for (const [name, info] of next) if (hosts.get(name)?.roomId !== info.roomId) emit('hostFound', info);
    hosts = next;
  }
  function stopDiscovery() {
    if (discovery) clearInterval(discovery);
    discovery = null; hosts.clear();
  }
  function close() {
    stopDiscovery();
    run('close');
    const old = server;
    server = target = peer = null; preview = false; connection = call = 'idle'; media = initialMedia();
    updateTimer();
    if (old) emit('serverState', {...old, state: 'stopped', status: 'stopped', isRunning: false});
  }
  function disconnect() {
    run('disconnect'); peer = null; preview = false;
    if (call !== 'idle') end();
    connect('disconnected'); updateTimer();
  }
  function rejected(error) {
    const pending = Promise.reject(error);
    pending.catch(() => {});
    return pending;
  }
  function toggle(key) {
    media = {...media, ...run(key)};
    emit('mediaState', {...media});
    return local ? (key === 'mic' ? !media.mic : media.camera) : media;
  }
  return Object.assign(api, {
    addListener() { count++; }, removeListeners(n) { count = Math.max(0, count - n); },
    mediaSource: () => run('source'),
    roomCode: () => run('code'),
    frame(source) { if (source === 'local' || source === 'remote') return run(source); throw new Error('Invalid stream'); },
    async getLocalIpAddress() { return ip; },
    async getDeviceName() { return device; },
    async startLocalServer(port = 0, room = '', name = device) {
      const info = run('listen', port, room, name);
      server = {...info, nsdServiceName: '', isRunning: true, nsdRegistered: false, message: ip === remoteIp ? 'Local sessions only' : 'Paired VPN session'};
      updateTimer(); emit('serverState', {...server, state: 'started', status: 'running'});
      return server;
    },
    async stopLocalServer() { close(); },
    async startDiscovery() { stopDiscovery(); scan(); discovery = setInterval(scan, 500); },
    async stopDiscovery() { stopDiscovery(); },
    connectToHost(address, port, room, name = device) {
      if (connection === 'connecting' || connection === 'connected') {
        if (target && address === target[0] && port === target[1] && room === target[2]) return Promise.resolve();
        return rejected(new Error('Disconnect before joining another room'));
      }
      try {
        if (address !== remoteIp) throw new Error('Address does not match the configured peer');
        run('connect', port, room, name);
      } catch (error) {
        failure(error.message);
        return rejected(error);
      }
      target = [address, port, room, name];
      connect('connecting'); updateTimer();
      return Promise.resolve();
    },
    async reconnectToHost() { if (!target) throw new Error('No previous room'); disconnect(); return api.connectToHost(...target); },
    async disconnectFromHost() { disconnect(); },
    async disconnect() { disconnect(); },
    async startLocalPreview() { run('preview'); preview = true; updateTimer(); },
    async stopLocalPreview() { run('stopPreview'); preview = false; updateTimer(); },
    async startVideoCall() { run('invite'); change('calling'); },
    async acceptCall() { run('accept'); change('connecting'); },
    async rejectCall() { run('reject'); end(local); },
    async endCall() { run('end'); end(); },
    async toggleCamera() { return toggle('camera'); },
    async toggleMicrophone() { return toggle('mic'); },
    async toggleSpeakerphone() { throw new Error('Use the system audio output selector'); },
    async switchCamera() { throw new Error('Only one external camera input is available'); },
    async handleAppStateChange(state) { if (state === 'background') close(); },
    async cleanupAllResources() { close(); },
    async getDiagnostics() {
      return {...run('stats'), mode: server ? 'host' : target ? 'client' : 'idle', connectionState: connection, callState: call,
        localIp: ip, port: (server ?? peer)?.port ?? 0, roomId: (server ?? peer)?.roomId ?? '', peerName: peer?.deviceName ?? '',
        peerIp: peer ? remoteIp : '', isMuted: !media.mic, isCameraEnabled: media.camera, isFrontCamera: true, isSpeakerOn: false,
        iceConnectionState: call === 'active' ? 'CONNECTED' : 'NEW', isNetworkAvailable: true};
    },
  });
};
