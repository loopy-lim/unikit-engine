module.exports = invoke => ({
  storage(operation, id, key = '', kind = '', data = '') {
    return invoke('mmkvStorage', {operation, id, key, kind, data});
  },
});
