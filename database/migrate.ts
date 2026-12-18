import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Db } from './connection';

export interface Migration {
  /** Numeric prefix of the file name; strictly increasing, starting at 1. */
  version: number;
  name: string;
  sql: string;
}

export class MigrationError extends Error {
  constructor(
    readonly code: 'NEWER_DATABASE' | 'CHECKSUM_MISMATCH' | 'MISSING_MIGRATION' | 'FAILED' | 'BAD_LIST',
    message: string,
    readonly backupPath?: string,
  ) {
    super(message);
    this.name = 'MigrationError';
  }
}

export interface MigrateOptions {
  now?: () => number;
  /** Directory for the pre-migration backup (`VACUUM INTO`). Skipped for in-memory databases or when omitted. */
  backupDir?: string;
  /** How many backups to keep (default 3). */
  keepBackups?: number;
}

export interface MigrateResult {
  applied: number[];
  currentVersion: number;
  backupPath?: string;
}

/** Line endings must not matter: a Windows checkout may turn LF into CRLF (git autocrlf), which is not a content change. */
export function normalizeSql(sql: string): string {
  return sql.replace(/\r\n?/g, '\n');
}

const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** SHA-256 of the migration text with line endings normalised to LF. */
export function checksum(sql: string): string {
  return sha(normalizeSql(sql));
}

/** Hash of the CRLF form of the same text, as stored by databases created from a CRLF checkout before normalisation existed. */
function crlfChecksum(sql: string): string {
  return sha(normalizeSql(sql).replace(/\n/g, '\r\n'));
}

const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  checksum   TEXT NOT NULL,
  applied_at INTEGER NOT NULL
)`;

function validateList(migrations: readonly Migration[]): void {
  migrations.forEach((m, i) => {
    if (m.version !== i + 1) throw new MigrationError('BAD_LIST', `Migration list must be 1..n without gaps (got ${m.version} at ${i})`);
  });
}

/**
 * Forward-only migration runner (DATABASE.md section 4).
 *  - each pending migration runs in its own BEGIN IMMEDIATE transaction (DDL is transactional in SQLite);
 *  - an applied migration whose checksum differs aborts (tamper / dev error);
 *  - a database newer than this build is refused (no downgrade);
 *  - a backup of the file is taken (VACUUM INTO) before the first pending migration of an existing database;
 *  - PRAGMA user_version mirrors the latest applied version.
 * Running it again on an up-to-date database is a no-op.
 */
export function runMigrations(db: Db, migrations: readonly Migration[], opts: MigrateOptions = {}): MigrateResult {
  validateList(migrations);
  const now = opts.now ?? Date.now;
  db.exec(CREATE_TABLE);

  const latest = migrations.length;
  const userVersion = Number(db.pragma('user_version', { simple: true }));
  if (userVersion > latest) {
    throw new MigrationError('NEWER_DATABASE', `Database schema v${userVersion} is newer than this DevBrowser build (v${latest}); refusing to start.`);
  }

  const applied = new Map<number, { name: string; checksum: string }>();
  for (const row of db.prepare('SELECT version, name, checksum FROM schema_migrations').all() as { version: number; name: string; checksum: string }[]) {
    applied.set(row.version, row);
  }
  const legacy: Migration[] = [];
  for (const [version, row] of applied) {
    const m = migrations[version - 1];
    if (!m) throw new MigrationError('NEWER_DATABASE', `Database contains migration v${version} unknown to this build.`);
    if (row.checksum === checksum(m.sql)) continue;
    // Same text with CRLF line endings: not a content change; the stored hash is rewritten below.
    if (row.checksum === crlfChecksum(m.sql)) legacy.push(m);
    else throw new MigrationError('CHECKSUM_MISMATCH', `Migration ${m.name} was modified after it was applied (checksum mismatch).`);
  }
  if (legacy.length > 0) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const upd = db.prepare('UPDATE schema_migrations SET checksum = ? WHERE version = ?');
      for (const m of legacy) upd.run(checksum(m.sql), m.version);
      db.exec('COMMIT');
    } catch (err) {
      if (db.inTransaction) db.exec('ROLLBACK');
      throw new MigrationError('FAILED', `Could not normalise migration checksums: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const pending = migrations.filter((m) => !applied.has(m.version));
  const result: MigrateResult = { applied: [], currentVersion: applied.size === 0 ? 0 : Math.max(...applied.keys()) };
  if (pending.length === 0) return result;

  const hadData = applied.size > 0;
  if (hadData && opts.backupDir) result.backupPath = backupBeforeMigrating(db, opts.backupDir, result.currentVersion, now(), opts.keepBackups ?? 3);

  // Table rebuilds need foreign keys off while the transaction runs; re-enabled and verified afterwards.
  for (const m of pending) {
    db.pragma('foreign_keys = OFF');
    try {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec(normalizeSql(m.sql));
        db.prepare('INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)').run(m.version, m.name, checksum(m.sql), now());
        db.pragma(`user_version = ${m.version}`);
        const violations = db.pragma('foreign_key_check') as unknown[];
        if (violations.length > 0) throw new Error(`foreign_key_check failed after ${m.name}`);
        db.exec('COMMIT');
      } catch (err) {
        if (db.inTransaction) db.exec('ROLLBACK');
        throw new MigrationError('FAILED', `Migration ${m.name} failed: ${err instanceof Error ? err.message : String(err)}`, result.backupPath);
      }
    } finally {
      db.pragma('foreign_keys = ON');
    }
    result.applied.push(m.version);
    result.currentVersion = m.version;
  }
  return result;
}

function backupBeforeMigrating(db: Db, dir: string, fromVersion: number, ts: number, keep: number): string {
  mkdirSync(dir, { recursive: true });
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
  } catch {
    /* in-memory or read-only: nothing to checkpoint */
  }
  const target = join(dir, `devbrowser-v${fromVersion}-${ts}.db`);
  db.prepare('VACUUM INTO ?').run(target);
  const backups = readdirSync(dir)
    .filter((f) => /^devbrowser-v\d+-\d+\.db$/.test(f))
    .sort((a, b) => Number(/-(\d+)\.db$/.exec(a)?.[1]) - Number(/-(\d+)\.db$/.exec(b)?.[1]));
  for (const old of backups.slice(0, Math.max(0, backups.length - keep))) {
    if (basename(old) !== basename(target) && existsSync(join(dir, old))) rmSync(join(dir, old), { force: true });
  }
  return target;
}

/** Directory used for backups next to the database file. */
export function backupDirFor(dbPath: string): string {
  return join(dirname(dbPath), 'backups');
}
