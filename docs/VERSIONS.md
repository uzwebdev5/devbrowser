# DevBrowser pinned versions

Status: compatibility probe done 2026-12-17 in a throwaway directory (not the project). Exact versions below. Pins are for `package.json` at project init (exact, `-E`). Items marked NOT VERIFIED were not confirmed by a successful run in this environment.

## 1. Pinned version table

| Package | Pinned | Latest on npm (2026-12-17) | Why pinned here | Status |
|---|---|---|---|---|
| electron | 45.8.1 | 45.8.1 | - | Installed. Binary NOT downloaded in probe (see 3) |
| electron-vite | 6.0.0 | 6.0.0 | - | Installed, peers satisfied |
| vite | 8.4.4 | 8.4.4 | - | Installed, peers satisfied (optional peers absent, fine) |
| @vitejs/plugin-react | 6.3.1 | 6.3.1 | - | Installed, peers satisfied (vite ^8) |
| typescript | 6.0.3 | 7.0.2 | See 2 | Installed, tsc passes |
| react | 19.3.1 | 19.3.1 | - | Installed |
| react-dom | 19.3.1 | 19.3.1 | - | Installed |
| @types/react | 19.3.4 | 19.3.4 | - | Installed |
| @types/react-dom | 19.3.0 | 19.3.0 | - | Installed |
| tailwindcss | 4.3.5 | 4.3.5 | - | Installed. shadcn/ui CLI compatibility NOT VERIFIED (D4 condition) |
| @tailwindcss/vite | 4.3.5 | 4.3.5 | - | Installed, peer vite ^8 satisfied |
| vitest | 5.1.2 | 5.1.2 | - | Installed, peer vite ^8 satisfied |
| better-sqlite3 | 13.2.0 | 13.2.0 | - | Installed (npm package; no Electron-ABI binary, see 3) |
| @types/better-sqlite3 | 9.6.0 | 9.6.0 | - | Installed |
| @electron/rebuild | 4.2.1 | 4.2.1 | - | Installed. Rebuild run FAILED (blocked network, see 3) |
| electron-builder | 26.18.0 | 26.18.0 | - | Installed; Linux `--dir` build verified, NSIS NOT built locally |
| electron-updater | 6.8.11 | - | Runtime dependency (Phase 6) | Installed, unit-tested with a fake; real feed NOT VERIFIED |
| @playwright/test | 1.66.1 | - | E2E (Phase 6) | Installed, 10 tests pass on Linux |
| @electron/fuses | 2.1.3 | - | Fuse verification script | Installed |
| zod | 4.6.7 | 4.6.7 | - | Installed, tsc passes |
| zustand | 5.1.0 | 5.1.0 | - | Installed |
| lucide-react | 1.94.0 | 1.94.0 | - | Installed |
| @ghostery/adblocker-electron | 2.20.3 | 2.20.3 | - | Installed, peer electron >11 satisfied. Electron runtime behaviour NOT VERIFIED |

Note on D3 (ad-block): the approved option C uses the core package `@ghostery/adblocker` (2.20.3, same version as the -electron package). It is installed as a direct dependency (Phase 2) and its API was checked against the installed `.d.ts`; the adblocker-electron package is listed here because it was in the probe set.

## 2. Why a package is not on its latest version

- **typescript 6.0.3 instead of 7.0.2.** TypeScript 7.0.2 ships the native (Go) compiler. Its package `exports` expose only `./unstable/*` subpaths and a `lib/version.cjs` main, with no classic `typescript` JS API (`createProgram`, etc.). Vite, electron-vite and vitest tooling and TS-API-based plugins rely on that API. No listed package declares a peer range on typescript, so 7.x would install, but tooling breakage is likely. 6.0.3 is the newest 6.x and is the chosen line. Re-evaluate when the tool chain confirms TS 7 API support (NOT VERIFIED).

No other package was held back; all others are at npm `latest`.

## 3. Command outputs (probe summary)

Environment: Node v22.23.5, npm 10.9.9, Linux. Probe dir: `/tmp/claude-0/s/282084274519/scratchpad/probe`.

1. Peer ranges checked with `npm view <pkg>@<ver> peerDependencies`: electron-vite 6.0.0 vite `^6||^7||^8`; @vitejs/plugin-react 6.3.1 vite `^8`; @tailwindcss/vite 4.3.5 vite `^5.2||^6||^7||^8`; vitest 5.1.2 vite `^6.4||^7||^8`. Shared vite 8.4.4 satisfies all four.
2. `npm install --no-audit --no-fund -E <set>`: **SUCCESS**, exit 0, `added 389 packages in 26s`. No ERESOLVE. `npm ls --all` shows only UNMET OPTIONAL DEPENDENCY lines (optional platform/peer packages); no invalid or missing required peers.
3. `npm install -E @types/better-sqlite3@9.6.0` (added afterwards, needed for step 4): **SUCCESS**, `added 5 packages`.
4. `npx @electron/rebuild -f -w better-sqlite3`: **FAILED**. node-gyp could not fetch Electron headers from www.electronjs.org: `Proxy response (403) !== 200 when HTTP Tunneling`. This is a sandbox network block (agent proxy), not a version conflict. The Electron binary was also not downloaded, so `node_modules/electron/dist` is absent. Result: Electron-ABI rebuild of better-sqlite3 is NOT VERIFIED. better-sqlite3 13.2.0 ships no prebuilt binaries: the install compiles it from source with node-gyp. Because it is N-API, the compiled binary is not tied to one Node or Electron ABI; the Electron-ABI rebuild is still NOT VERIFIED here.
5. `npx tsc --noEmit -p tsconfig.json` (strict, `moduleResolution: bundler`) on a sample file importing `electron`, `better-sqlite3` (+ types), `react`, `zod`: **SUCCESS**, exit 0, no diagnostics. Before installing @types/better-sqlite3 the same check failed with TS7016 (missing declaration), which confirms the types package is required.

## 4. Open items (NOT VERIFIED)

- Electron-ABI rebuild of better-sqlite3 (needs network to electronjs.org in the real environment, e.g. the Windows dev machine or CI).
- Electron runtime startup, electron-vite build output, and `@ghostery/adblocker-electron` behaviour with Electron 45.
- tailwindcss v4 + shadcn/ui CLI compatibility (D4 condition).
- electron-builder NSIS packaging for Windows x64 (not attempted).
- Vitest run (not attempted; only install and peer resolution checked).

Phase 6 notes: `overrides` pin `semver` 7.8.6 (for electron-updater only) to clear an audit advisory. A `tar` 8.1.9 override was tried and removed: it breaks node-gyp 12.4.0 (needs tar ^7.5.4), so the dev-only tar advisory stays open. `electron`, `react`, `react-dom`, `lucide-react`, `zustand` are devDependencies (bundled or supplied by the packager).
