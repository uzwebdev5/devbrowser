import { existsSync, renameSync } from 'node:fs';
import { openDatabase, type Db } from './connection';

export interface OpenResult {
  db: Db;
  /** Set when the previous file was unusable and has been moved aside; a fresh database was created. */
  recoveredFrom?: string;
}

/**
 * Opens the database file. If it is corrupt or not a database (SQLITE_CORRUPT / SQLITE_NOTADB, or
 * `quick_check` fails), the file and its WAL/SHM are renamed to `<file>.corrupt-<ts>` and a fresh database is
 * created, so the app can start; the caller tells the user (ARCHITECTURE.md section 9). The old file is never
 * deleted.
 */
export function openWithRecovery(path: string, now: () => number = Date.now): OpenResult {
  const healthy = (db: Db): boolean => {
    const rows = db.pragma('quick_check') as { quick_check: string }[];
    return rows.length === 1 && rows[0]?.quick_check === 'ok';
  };
  if (path !== ':memory:' && existsSync(path)) {
    let db: Db | undefined;
    try {
      db = openDatabase(path);
      if (healthy(db)) return { db };
    } catch (err) {
      const code = (err as { code?: string }).code ?? '';
      if (!/SQLITE_(CORRUPT|NOTADB)/.test(code)) {
        db?.close();
        throw err;
      }
    }
    // Every handle must be closed before renaming: Windows refuses to rename an open file (EBUSY).
    try {
      db?.close();
    } catch {
      /* already unusable; the file is moved aside next */
    }
    const moved = `${path}.corrupt-${now()}`;
    renameSync(path, moved);
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(path + suffix)) renameSync(path + suffix, moved + suffix);
    }
    return { db: openDatabase(path), recoveredFrom: moved };
  }
  return { db: openDatabase(path) };
}
