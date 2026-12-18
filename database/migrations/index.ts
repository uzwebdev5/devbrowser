import type { Migration } from '../migrate';
import core0001 from './0001_core.sql?raw';
import privacy0002 from './0002_privacy.sql?raw';
import workspacesVault0003 from './0003_workspaces_vault.sql?raw';
import aiTranslate0004 from './0004_ai_translate.sql?raw';
import vpn0005 from './0005_vpn.sql?raw';

/**
 * Ordered list of forward-only migrations. SQL lives in NNNN_name.sql files and is inlined at build time
 * (`?raw`), so the packaged app needs no loose SQL files. Never edit a shipped migration: add a new one
 * (the checksum of an applied migration is verified at startup).
 */
export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: '0001_core', sql: core0001 },
  { version: 2, name: '0002_privacy', sql: privacy0002 },
  { version: 3, name: '0003_workspaces_vault', sql: workspacesVault0003 },
  { version: 4, name: '0004_ai_translate', sql: aiTranslate0004 },
  { version: 5, name: '0005_vpn', sql: vpn0005 },
];
