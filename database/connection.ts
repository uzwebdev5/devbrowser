import Database from 'better-sqlite3';

export type Db = Database.Database;

export interface OpenOptions {
  /** Open read-only (used by diagnostics). Default false. */
  readonly?: boolean;
}

/**
 * Opens a connection and applies the pragmas from DATABASE.md section 1.
 * `:memory:` is allowed (tests); WAL silently stays `memory` there.
 */
export function openDatabase(path: string, opts: OpenOptions = {}): Db {
  const db = new Database(path, { readonly: opts.readonly ?? false });
  try {
    applyPragmas(db);
  } catch (err) {
    // Release the file handle: Windows cannot rename or delete a file that is still open.
    db.close();
    throw err;
  }
  return db;
}

export function applyPragmas(db: Db): void {
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('secure_delete = ON');
  db.pragma('trusted_schema = OFF');
}

/** Runs `fn` in one transaction (BEGIN IMMEDIATE); nested calls join the outer transaction. */
export function inTransaction<T>(db: Db, fn: () => T): T {
  if (db.inTransaction) return fn();
  return db.transaction(fn).immediate();
}
