const {UniKitSQLite} = require('react-native').NativeModules;
let promises = false;

function statement(entry) {
  if (typeof entry === 'string') return [entry, []];
  if (!Array.isArray(entry) || entry.length > 2 || typeof entry[0] !== 'string') {
    throw new TypeError('Expected SQL or [SQL, params]');
  }
  const [sql, params = []] = entry;
  if (!Array.isArray(params)) throw new TypeError('Expected SQLite parameters');
  for (const param of params) {
    if (param !== null && typeof param !== 'string' && typeof param !== 'boolean' &&
        !(Number.isFinite(param) && (!Number.isInteger(param) || Number.isSafeInteger(param)))) {
      throw new TypeError('Unsupported SQLite parameter');
    }
  }
  return [sql, params];
}

module.exports = {
  enablePromise(enabled) {
    if (enabled !== true) throw new Error('Only SQLite promise mode is supported');
    promises = true;
  },
  async openDatabase(options) {
    if (!promises || arguments.length !== 1 || typeof options?.name !== 'string' ||
        Object.keys(options).some(key => key !== 'name' && key !== 'location') ||
        (options.location !== undefined && options.location !== 'default')) {
      throw new Error('Expected SQLite promise mode and default storage');
    }
    const {name} = options;
    let closed = false;
    function run(entries) {
      if (closed) throw new Error('Database is closed');
      return UniKitSQLite.batch(name, JSON.stringify(Array.from(entries, statement)));
    }
    run([]);
    return {
      async executeSql(sql, params = []) {
        if (arguments.length > 2) throw new Error('SQLite callbacks are unsupported');
        const [result] = run([[sql, params]]);
        const {rows} = result;
        return [{...result, rows: {length: rows.length, item: i => rows[i], raw: () => rows.slice()}}];
      },
      async sqlBatch(entries) {
        if (arguments.length !== 1 || !Array.isArray(entries)) throw new TypeError('Expected SQLite batch');
        run(entries);
      },
      async close() { closed = true; },
    };
  },
};
