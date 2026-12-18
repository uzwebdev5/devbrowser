import { defineConfig } from '@playwright/test';

// E2E for the Electron app via `_electron.launch` (tests/e2e). Run with `npm run test:e2e` (builds first). On Linux wrap
// in a virtual display: `xvfb-run -a npm run test:e2e`. One worker: each test launches its own app with a fresh profile.
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.e2e.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: { trace: 'off' },
});
