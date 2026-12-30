const gallery = globalThis.nativeModuleProxy.GalleryModule;
const unsupported = async () => { throw new Error('Only browsing and favorites are available for imported photos'); };
module.exports = {
  checkMediaPermission: gallery.permission,
  requestMediaPermission: gallery.permission,
  loadGalleryPhotos: gallery.getPhotos,
  loadFavoriteIds: gallery.getFavorites,
  toggleFavoritePhoto: gallery.toggleFavorite,
  setFavoritesBatch: gallery.setFavoritesBatch,
  deleteGalleryPhoto: unsupported,
  deleteGalleryPhotosBatch: unsupported,
  requestPinHomeWidget: unsupported,
  shareGalleryPhoto: unsupported,
  shareGalleryPhotosBatch: unsupported,
  saveEditedGalleryPhoto: unsupported,
  usesSystemDeleteConfirmation: () => false,
};
