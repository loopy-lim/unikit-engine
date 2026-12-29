module.exports = invoke => ({
  getRandomBase64(size) {
    if (!Number.isSafeInteger(size) || size < 0 || size > 65536) throw new RangeError('Invalid random byte count');
    return invoke('linuxRandom', {size}).data;
  },
});
