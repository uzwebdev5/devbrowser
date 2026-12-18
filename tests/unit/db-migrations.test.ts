import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../database/connection';
import { MigrationError, checksum, runMigrations, type Migration } from '../../database/migrate';
import { MIGRATIONS } from '../../database/migrations';
import { openAndMigrate, openMemoryDatabase } from '../../database';
import { openWithRecovery } from '../../database/recovery';
import { newId } from '../../database/ids';

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'db-test-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const tables = (db: Database.Database): string[] =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);

describe('migrations', () => {
  it('creates the full schema on a fresh database', () => {
    const db = openMemoryDatabase();
    expect(tables(db)).toEqual(
      ['blocked_requests', 'bookmark_folders', 'bookmarks', 'browser_settings', 'downloads', 'filter_lists', 'history', 'permissions', 'schema_migrations', 'search_engines', 'shield_settings', 'tabs', 'workspace_tabs', 'workspaces', 'password_vault', 'ai_providers', 'ai_conversations', 'ai_messages', 'ai_consents', 'translation_providers', 'translation_history', 'vpn_profiles'].sort(),
    );
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    // Seeds: default workspace + the four D6 search engines with DuckDuckGo as default.
    expect((db.prepare('SELECT id FROM workspaces WHERE is_default = 1').all() as unknown[]).length).toBe(1);
    expect((db.prepare('SELECT id FROM search_engines WHERE is_default = 1').get() as { id: string }).id).toBe('duckduckgo');
    expect((db.prepare('SELECT COUNT(*) c FROM search_engines').get() as { c: number }).c).toBe(4);
  });

  it('is idempotent: a second run applies nothing and changes nothing', () => {
    const db = openMemoryDatabase();
    const before = db.prepare('SELECT * FROM schema_migrations').all();
    const again = runMigrations(db, MIGRATIONS);
    expect(again.applied).toEqual([]);
    expect(db.prepare('SELECT * FROM schema_migrations').all()).toEqual(before);
  });

  it('enforces foreign keys and CHECK constraints', () => {
    const db = openMemoryDatabase();
    const now = Date.now();
    expect(() =>
      db.prepare("INSERT INTO bookmarks (id, folder_id, url, title, position, created_at, updated_at) VALUES ('b', 'nope', 'https://a', 't', 0, ?, ?)").run(now, now),
    ).toThrow(/FOREIGN KEY/);
    expect(() =>
      db.prepare("INSERT INTO history (id, url, host, visited_at, transition) VALUES ('h', 'https://a', 'a', ?, 'bogus')").run(now),
    ).toThrow(/CHECK/);
    expect(() => db.prepare("INSERT INTO browser_settings (id, key, value_json, created_at, updated_at) VALUES ('s', 'k', '{bad', ?, ?)").run(now, now)).toThrow(/CHECK/);
  });

  it('refuses a modified applied migration (checksum mismatch)', () => {
    const db = new Database(':memory:');
    runMigrations(db, [MIGRATIONS[0] as Migration]);
    const tampered: Migration[] = [{ ...(MIGRATIONS[0] as Migration), sql: `${(MIGRATIONS[0] as Migration).sql}\n-- edited` }];
    expect(() => runMigrations(db, tampered)).toThrow(MigrationError);
    expect(() => runMigrations(db, tampered)).toThrow(/checksum/);
  });

  it('accepts a database whose stored hashes are of the CRLF text and rewrites them to the LF hash', () => {
    const db = openMemoryDatabase();
    runMigrations(db, MIGRATIONS);
    const crlfHash = (sql: string): string => createHash('sha256').update(sql.replace(/\r\n?/g, '\n').replace(/\n/g, '\r\n'), 'utf8').digest('hex');
    for (const m of MIGRATIONS) db.prepare('UPDATE schema_migrations SET checksum = ? WHERE version = ?').run(crlfHash(m.sql), m.version);
    // The build now carries CRLF text (as a Windows checkout would) and the stored rows are CRLF-hashed.
    const crlfBuild = MIGRATIONS.map((m) => ({ ...m, sql: m.sql.replace(/\r\n?/g, '\n').replace(/\n/g, '\r\n') }));
    expect(runMigrations(db, crlfBuild).applied).toEqual([]);
    const rows = db.prepare('SELECT version, checksum FROM schema_migrations ORDER BY version').all() as { version: number; checksum: string }[];
    expect(rows.map((r) => r.checksum)).toEqual(MIGRATIONS.map((m) => checksum(m.sql)));
    // And the LF build opens it too (and a CRLF-text build hashes the same as LF text).
    expect(runMigrations(db, MIGRATIONS).applied).toEqual([]);
    expect(checksum(crlfBuild[0]!.sql)).toBe(checksum(MIGRATIONS[0]!.sql));
  });

  it('still refuses real content changes in a CRLF-hashed database', () => {
    const db = openMemoryDatabase();
    runMigrations(db, MIGRATIONS);
    db.prepare('UPDATE schema_migrations SET checksum = ? WHERE version = 1').run(createHash('sha256').update('something else\r\n', 'utf8').digest('hex'));
    expect(() => runMigrations(db, MIGRATIONS)).toThrow(/checksum/);
    const tampered = MIGRATIONS.map((m) => (m.version === 1 ? { ...m, sql: `${m.sql}\n-- edit` } : m));
    const db2 = openMemoryDatabase();
    runMigrations(db2, MIGRATIONS);
    expect(() => runMigrations(db2, tampered)).toThrow(MigrationError);
  });

  it('leaves an existing LF database untouched', () => {
    const db = openMemoryDatabase();
    runMigrations(db, MIGRATIONS);
    const before = db.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
    expect(runMigrations(db, MIGRATIONS).applied).toEqual([]);
    expect(db.prepare('SELECT * FROM schema_migrations ORDER BY version').all()).toEqual(before);
  });

  it('refuses a database newer than the build and a gapped list', () => {
    const db = openMemoryDatabase();
    db.pragma('user_version = 99');
    expect(() => runMigrations(db, MIGRATIONS)).toThrow(/newer/);
    expect(() => runMigrations(new Database(':memory:'), [{ version: 2, name: 'x', sql: '' }])).toThrow(MigrationError);
  });

  it('rolls a failing migration back completely and leaves the previous version intact', () => {
    const db = new Database(':memory:');
    const good: Migration = { version: 1, name: 'one', sql: 'CREATE TABLE a (id INTEGER PRIMARY KEY);' };
    const bad: Migration = { version: 2, name: 'two', sql: 'CREATE TABLE b (id INTEGER); INSERT INTO nope VALUES (1);' };
    runMigrations(db, [good]);
    expect(() => runMigrations(db, [good, bad])).toThrow(/Migration two failed/);
    expect(tables(db)).not.toContain('b');
    expect(db.pragma('user_version', { simple: true })).toBe(1);
    expect(db.prepare('SELECT COUNT(*) c FROM schema_migrations').get()).toEqual({ c: 1 });
    expect(db.inTransaction).toBe(false);
  });

  it('applies later migrations on top of an existing database and takes a backup first', () => {
    const dir = tmp();
    const file = join(dir, 'x.db');
    const db = openDatabase(file);
    const m1: Migration = { version: 1, name: 'one', sql: 'CREATE TABLE a (id INTEGER PRIMARY KEY, v TEXT); INSERT INTO a (v) VALUES (\'keep\');' };
    const m2: Migration = { version: 2, name: 'two', sql: 'ALTER TABLE a ADD COLUMN w TEXT;' };
    runMigrations(db, [m1], { backupDir: join(dir, 'backups') });
    const r = runMigrations(db, [m1, m2], { backupDir: join(dir, 'backups'), now: () => 1234 });
    expect(r.applied).toEqual([2]);
    expect(r.backupPath && existsSync(r.backupPath)).toBe(true);
    const backup = new Database(r.backupPath as string, { readonly: true });
    expect(backup.prepare('SELECT v FROM a').get()).toEqual({ v: 'keep' });
    backup.close();
    expect(db.prepare('SELECT checksum FROM schema_migrations WHERE version = 2').get()).toEqual({ checksum: checksum(m2.sql) });
    db.close();
  });

  it('keeps only the newest 3 backups', () => {
    const dir = tmp();
    const db = openDatabase(join(dir, 'x.db'));
    const list: Migration[] = [{ version: 1, name: 'one', sql: 'CREATE TABLE t0 (id INTEGER);' }];
    runMigrations(db, list);
    for (let v = 2; v <= 7; v++) {
      list.push({ version: v, name: `m${v}`, sql: `CREATE TABLE t${v} (id INTEGER);` });
      runMigrations(db, list, { backupDir: join(dir, 'b'), now: () => v * 1000 });
    }
    expect(readdirSync(join(dir, 'b')).length).toBe(3);
    db.close();
  });
});

describe('connection and recovery', () => {
  it('uses WAL, foreign keys and the documented pragmas on a file database', () => {
    const dir = tmp();
    const { db } = openAndMigrate(join(dir, 'app.db'));
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('synchronous', { simple: true })).toBe(1); // NORMAL
    expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
    db.close();
  });

  it('keeps committed data across reopen (durability) and passes quick_check', () => {
    const dir = tmp();
    const file = join(dir, 'app.db');
    const a = openAndMigrate(file).db;
    a.prepare("INSERT INTO browser_settings (id, key, value_json, created_at, updated_at) VALUES (?, 'ui.theme', '\"light\"', 1, 1)").run(newId());
    a.close();
    const b = openAndMigrate(file);
    expect(b.migration.applied).toEqual([]);
    expect(b.db.prepare("SELECT value_json FROM browser_settings WHERE key='ui.theme'").get()).toEqual({ value_json: '"light"' });
    b.db.close();
  });

  it('moves a corrupt database aside and starts fresh without deleting it', () => {
    const dir = tmp();
    const file = join(dir, 'app.db');
    writeFileSync(file, Buffer.from('this is definitely not a sqlite database'.repeat(50)));
    const r = openAndMigrate(file, () => 42);
    expect(r.recoveredFrom).toBe(`${file}.corrupt-42`);
    expect(existsSync(`${file}.corrupt-42`)).toBe(true);
    expect(tables(r.db)).toContain('history');
    r.db.close();
  });

  it('openWithRecovery does not touch a healthy database', () => {
    const dir = tmp();
    const file = join(dir, 'ok.db');
    openWithRecovery(file).db.close();
    const again = openWithRecovery(file);
    expect(again.recoveredFrom).toBeUndefined();
    again.db.close();
  });

  it('generates time-ordered uuid-v7 ids', () => {
    const a = newId(1_000);
    const b = newId(2_000);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a < b).toBe(true);
  });
});
