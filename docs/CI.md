# CI

Workflow: `.github/workflows/ci.yml`

## What it checks

Runs on pushes and pull requests to `main`, and on manual dispatch. Each job runs on a matrix of `windows-latest` and `ubuntu-latest`, with Node 22 and the npm cache:

1. `npm ci`
2. `npm run typecheck` (TypeScript, node and web configs)
3. `npm test` (Vitest)
4. `npm run build` (electron-vite build)

Permissions are `contents: read` only. No secrets are used. Runs for the same ref cancel the in-progress run when a new one starts.

## E2E job (ci.yml)

`e2e`: Playwright against the built app (`npm run test:e2e`, 10 tests), on ubuntu under `xvfb-run -a` and on windows. Traces off.

## Windows build workflow

`.github/workflows/build-windows.yml` (manual dispatch and pushes to main; permissions `contents: read`; it never publishes or tags).
- `build` (windows-latest, Node 22): `npm ci`, typecheck, tests, then `npm run dist:win` (NSIS installer plus portable exe). The signing mode is detected from secrets (`CSC_LINK`, or the `AZURE_*` set); with none, the build is unsigned and the signing step is skipped. Verifies outputs and fuses, uploads artifact `devbrowser-windows-x64` for 14 days.
- `install-smoke`: silent install, checks the exe, uninstaller and shortcuts, runs the packaged smoke (`DEVBROWSER_SMOKE_QUIT=1`) and fuse check, runs the portable exe, silent uninstall and removal check.

## What it cannot check yet

- The Windows installer workflow has not run yet at the time of writing (written without a Windows machine); expect first-run fixes.
- Upgrade in place and auto-update need two published versions: manual.
- Signed builds: no code-signing certificates are configured.
- VPN behaviour: no network or VPN is available on the runners.
- DPAPI behaviour at runtime: the Windows job only compiles and tests; it does not exercise DPAPI-backed secret storage in a running app.
- SmartScreen, antivirus and DPI behaviour.

## Running it manually

- In the GitHub UI: Actions, then CI, then "Run workflow", choose a branch.
- From the CLI: `gh workflow run ci.yml --ref <branch>`, then `gh run watch`.

To reproduce locally: `npm ci && npm run typecheck && npm test && npm run build`.
