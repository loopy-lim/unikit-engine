module.exports = invoke => ({
  batch(name, batch) {
    return JSON.parse(invoke('linuxOpSqlite', {name, batch}).json);
  },
});
