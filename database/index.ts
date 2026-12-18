import { dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import { openWithRecovery, type OpenResult } from './recovery';
import { backupDirFor, runMigrations, type MigrateResult } from './migrate';
import { MIGRATIONS } from './migrations';
import type { Db } from './connection';

export interface Opened extends OpenResult {
  migration: MigrateResult;
}

/** Opens (with corruption recovery) and migrates the application database. */
export function openAndMigrate(path: string, now: () => number = Date.now): Opened {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const opened = openWithRecovery(path, now);
  const migration = runMigrations(opened.db, MIGRATIONS, {
    now,
    ...(path === ':memory:' ? {} : { backupDir: backupDirFor(path) }),
  });
  return { ...opened, migration };
}

/** Fresh in-memory database at the latest schema (tests). */
export function openMemoryDatabase(): Db {
  return openAndMigrate(':memory:').db;
}

export type { Db } from './connection';
export { createRepositories, MemoryPermissionStore, NullDownloadRepository, type Repositories, type VpnRepository, type VpnProfileRow, type VpnProfileConfig, type NewVpnProfile } from './repositories';
