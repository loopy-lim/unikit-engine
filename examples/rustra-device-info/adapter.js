module.exports = invoke => {
  const read = process => invoke('linuxMemory', {process}).bytes;
  const unsupported = () => { throw new Error('Device event subscriptions are unavailable on Linux'); };
  return {
    getTotalMemorySync: () => read(false),
    getTotalMemory: async () => read(false),
    getUsedMemorySync: () => read(true),
    getUsedMemory: async () => read(true),
    addListener: unsupported,
    removeListeners: unsupported,
  };
};
