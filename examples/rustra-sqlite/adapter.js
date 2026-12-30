module.exports = invoke => ({
  batch(name, batch) {
    return JSON.parse(invoke('linuxSqlite', {name, batch}).json);
  },
});
