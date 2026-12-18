// Native module setup for better-sqlite3 (decision D1).
//
// better-sqlite3 13.x ships NO prebuilt binaries: `npm install` always compiles it with node-gyp (on Windows this
// needs the MSVC "Desktop development with C++" toolchain). It is built on N-API, so the single compiled binary is
// ABI-stable and loads in plain Node (Vitest) and in Electron. `electron-rebuild` below is therefore only a safety
// net that recompiles against Electron's headers; the result is still N-API, so Vitest keeps working.
// This script never fails the install: it tries the rebuild, then verifies the module actually loads in Node.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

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
    console.warn('[postinstall] electron-rebuild failed or was unavailable; keeping the binary node-gyp compiled during npm install (N-API: works in Node and Electron).');
  }
}

// electron 45 has no install script: its binary is downloaded lazily (node_modules/electron/index.js). Fetch it now so
// `npm start`, electron-vite and the e2e tests work on a fresh clone. Never fails the install (the host may be blocked).
if (process.env.ELECTRON_SKIP_BINARY_DOWNLOAD) {
  console.log('[postinstall] ELECTRON_SKIP_BINARY_DOWNLOAD is set: not downloading the Electron binary');
} else {
  try {
    const electronDir = dirname(require.resolve('electron/package.json'));
    const present = existsSync(join(electronDir, 'path.txt')) && existsSync(join(electronDir, 'dist'));
    if (!present) {
      console.log('[postinstall] downloading the Electron binary...');
      const d = spawnSync(process.execPath, [join(electronDir, 'install.js')], { stdio: 'inherit' });
      if (d.status !== 0) console.warn('[postinstall] WARNING: the Electron binary could not be downloaded. The app will not start until it is: run `node node_modules/electron/install.js` with network access.');
    }
  } catch (e) {
    console.warn('[postinstall] could not check the Electron binary:', e instanceof Error ? e.message : e);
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
