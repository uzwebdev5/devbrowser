import type { Migration } from '../migrate';
import core0001 from './0001_core.sql?raw';
import privacy0002 from './0002_privacy.sql?raw';

/**
 * Ordered list of forward-only migrations. SQL lives in NNNN_name.sql files and is inlined at build time
 * (`?raw`), so the packaged app needs no loose SQL files. Never edit a shipped migration: add a new one
 * (the checksum of an applied migration is verified at startup).
 */
export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: '0001_core', sql: core0001 },
  { version: 2, name: '0002_privacy', sql: privacy0002 },
];
