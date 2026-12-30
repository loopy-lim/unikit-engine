module.exports = invoke => {
  const error = errorMessage => ({errorCode: 'others', errorMessage});
  return {
    launchCamera(_, callback) {
      callback({errorCode: 'camera_unavailable', errorMessage: 'Camera capture is not supported on Linux'});
    },
    launchImageLibrary(options, callback) {
      const {mediaType, maxWidth: width, maxHeight: height, selectionLimit, quality, includeExtra, restrictMimeTypes} = options;
      if (mediaType !== 'photo' || selectionLimit !== 1 || quality !== 1 || includeExtra || restrictMimeTypes?.length ||
          ![width, height].every(value => Number.isInteger(value) && value >= 0 && value <= 4096)) {
        callback(error('Expected a single PNG or JPEG photo without extra metadata or compression options'));
        return;
      }
      function poll(start) {
        let result;
        try { result = invoke('linuxPickPhoto', {start, width, height}); }
        catch (e) { callback(error(e.message)); return; }
        if (result.status === 'pending') { setTimeout(poll, 100, false); return; }
        if (result.status === 'cancelled') { callback({didCancel: true}); return; }
        if (result.status !== 'selected') {
          callback(error(result.status === 'invalid' ? 'Invalid or oversized image' : 'Desktop file chooser unavailable'));
          return;
        }
        callback({assets: [{uri: 'data:image/png;base64,' + result.data, type: 'image/png',
          width: result.width, height: result.height, fileSize: result.size,
          ...(options.includeBase64 && {base64: result.data})}]});
      }
      poll(true);
    },
  };
};
