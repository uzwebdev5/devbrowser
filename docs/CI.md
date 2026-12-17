# CI

Workflow: `.github/workflows/ci.yml`

## What it checks

Runs on pushes and pull requests to `main`, and on manual dispatch. Each job runs on a matrix of `windows-latest` and `ubuntu-latest`, with Node 22 and the npm cache:

1. `npm ci`
2. `npm run typecheck` (TypeScript, node and web configs)
3. `npm test` (Vitest)
4. `npm run build` (electron-vite build)

Permissions are `contents: read` only. No secrets are used. Runs for the same ref cancel the in-progress run when a new one starts.

## What it cannot check yet

- The installer build (electron-builder / packaging) is not part of CI.
- Signed builds: no code-signing certificates are configured.
- VPN behaviour: no network or VPN is available on the runners.
- DPAPI behaviour at runtime: the Windows job only compiles and tests; it does not exercise DPAPI-backed secret storage in a running app.
- Running the Electron app itself (no UI or end-to-end tests in CI).

## Running it manually

- In the GitHub UI: Actions, then CI, then "Run workflow", choose a branch.
- From the CLI: `gh workflow run ci.yml --ref <branch>`, then `gh run watch`.

To reproduce locally: `npm ci && npm run typecheck && npm test && npm run build`.
