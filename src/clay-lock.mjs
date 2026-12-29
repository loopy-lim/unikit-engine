import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';

export function withSetupLock(path, task) {
  mkdirSync(dirname(path), {recursive: true});
  const {DatabaseSync} = process.getBuiltinModule('node:sqlite');
  const lock = new DatabaseSync(path);
  try {
    try { lock.exec('PRAGMA busy_timeout=30000; BEGIN IMMEDIATE'); }
    catch (error) {
      if (error.errcode !== 5) throw error;
      throw new Error(`Clay setup already in progress: ${path}`, {cause: error});
    }
    return task();
  } finally {
    lock.close();
  }
}
