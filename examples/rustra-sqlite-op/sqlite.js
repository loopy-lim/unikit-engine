const {UniKitOpSQLite} = require('react-native').NativeModules;

function statement(sql, params = []) {
  if (typeof sql !== 'string' || !Array.isArray(params)) throw new TypeError('Expected SQL and parameters');
  for (const param of params) {
    if (param !== null && typeof param !== 'string' && typeof param !== 'boolean' &&
        !(Number.isFinite(param) && (!Number.isInteger(param) || Number.isSafeInteger(param)))) {
      throw new TypeError('Unsupported SQLite parameter');
    }
  }
  return [sql, params];
}

function open(options) {
  if (typeof options?.name !== 'string' || Object.keys(options).some(key => key !== 'name')) {
    throw new Error('Only a SQLite database name is supported');
  }
  const {name} = options;
  let closed = false;
  function run(entries) {
    if (closed) throw new Error('Database is closed');
    return UniKitOpSQLite.batch(name, JSON.stringify(entries));
  }
  run([]);
  return {
    async execute(sql, params) {
      return run([statement(sql, params)])[0];
    },
    async executeBatch(commands) {
      const entries = [];
      for (const command of commands) {
        if (!Array.isArray(command) || command.length > 2) throw new TypeError('Expected SQLite batch tuple');
        const [sql, params] = command;
        if (Array.isArray(params) && Array.isArray(params[0])) {
          for (const row of params) entries.push(statement(sql, row));
        } else {
          entries.push(statement(sql, params));
        }
      }
      return {rowsAffected: run(entries).reduce((n, result) => n + result.rowsAffected, 0)};
    },
    close() { closed = true; },
  };
}

module.exports = {open};
