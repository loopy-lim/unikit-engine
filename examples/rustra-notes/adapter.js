module.exports = invoke => ({
  async loadNotes() { return invoke('loadNotes', {}).json; },
  async saveNotes(json) {
    invoke('saveNotes', {json});
    return 'ok';
  },
});
