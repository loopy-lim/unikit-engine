module.exports = invoke => {
  const read = (operation, ids = []) => JSON.parse(invoke('linuxGallery', {operation, ids}).json);
  return {
    async permission() { return read('permission'); },
    async getPhotos() { return read('list'); },
    async getFavorites() { return read('favorites'); },
    async toggleFavorite(id) { return read('toggle', [id]).includes(id); },
    async setFavoritesBatch(ids, favorite) { return read(favorite ? 'add' : 'remove', ids); },
  };
};
