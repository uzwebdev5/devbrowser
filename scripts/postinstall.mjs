// Native module setup for better-sqlite3 (decision D1).
//
// better-sqlite3 13.x is built on N-API, so its prebuilt binary is ABI-stable: the same file loads in plain Node
// (Vitest) and in Electron. `electron-rebuild` therefore only matters when no prebuild exists for the platform
// (it then compiles against Electron's headers; the result is still N-API, so Vitest keeps working).
// This script never fails the install: it tries the rebuild, then verifies the module actually loads in Node.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';

if (process.env.DEVBROWSER_SKIP_REBUILD === '1') {
  console.log('[postinstall] DEVBROWSER_SKIP_REBUILD=1: skipping electron-rebuild');
} else {
  const r = spawnSync(npx, ['--no-install', 'electron-rebuild', '-f', '-w', 'better-sqlite3'], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (r.status !== 0) {
    console.warn('[postinstall] electron-rebuild failed or was unavailable; falling back to the prebuilt N-API binary.');
  }
}

try {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  const v = db.prepare('select sqlite_version() as v').get().v;
  db.close();
  console.log(`[postinstall] better-sqlite3 loads under Node ${process.version} (SQLite ${v})`);
} catch (e) {
  console.error('[postinstall] better-sqlite3 cannot be loaded:', e instanceof Error ? e.message : e);
  process.exitCode = 1;
}
