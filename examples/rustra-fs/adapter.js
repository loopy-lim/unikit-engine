module.exports = invoke => {
  const call = (operation, path, data = '') => {
    const result = invoke('documentFile', {operation, path, data});
    if (result.missing) throw Object.assign(new Error(`ENOENT: no such file or directory, '${path}'`), {code: 'ENOENT'});
    return result;
  };
  const unsupported = () => { throw new Error('RNFS transfer events are unavailable on Linux'); };
  return {
    RNFSDocumentDirectoryPath: '/Documents',
    exists: async path => call('exists', path).exists,
    readFile: async path => call('read', path).data,
    writeFile: async (path, data, options) => {
      if (options?.append) throw new Error('RNFS append is unavailable on Linux');
      call('write', path, data);
    },
    unlink: async path => { call('unlink', path); },
    addListener: unsupported,
    removeListeners: unsupported,
  };
};
