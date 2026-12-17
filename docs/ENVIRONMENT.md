# DevBrowser — Environment and Dependency Check

Recorded by the FILES & SUPPORT agent. Only values printed by the commands below are recorded here. Anything not checked is marked NOT VERIFIED.

## 1. Local environment (build host)

| Item | Result |
|---|---|
| OS | Ubuntu 24.04.5 LTS (Linux 6.18.44-fc-v2771, x86_64) |
| node | v22.23.5 |
| npm | 10.9.9 |
| python3 | Python 3.13.18 (/usr/local/bin/python3) |
| gcc / g++ | gcc 13.3.0 (Ubuntu 13.3.0-6ubuntu2~24.04.1) at /usr/bin/gcc, /usr/bin/g++ |
| make | /usr/bin/make present |
| wine / wine64 | NOT INSTALLED (`which wine wine64` returned nothing) |

## 2. Latest versions (`npm view <pkg> version`, checked 2026-12-17)

| Package | Latest version | Notes |
|---|---|---|
| electron | 45.8.1 | dist-tag `latest` = 45.8.1; `engines.node` = `>= 22.12.0` (npm package requirement, not the bundled Node version) |
| react | 19.3.1 | |
| react-dom | 19.3.1 | |
| typescript | 7.0.2 | Major version 7 as reported by npm; verify tooling compatibility before pinning |
| vite | 8.4.4 | |
| @vitejs/plugin-react | 6.3.1 | peerDeps: vite `^8.0.0`, oxc-transform-react `>=0.152.0 <0.157.0`, @rolldown/plugin-babel, babel-plugin-react-compiler (optional) |
| electron-vite | 6.0.0 | peerDeps: vite `^6 \|\| ^7 \|\| ^8`, @swc/core `^1.0.0` |
| vite-plugin-electron | 1.2.0 | peerDeps: vite `>=6`, vite-plugin-electron-renderer `*` |
| tailwindcss | 4.3.5 | |
| @tailwindcss/vite | 4.3.5 | peerDeps: vite `^5.2.0 \|\| ^6 \|\| ^7 \|\| ^8` |
| lucide-react | 1.94.0 | |
| zustand | 5.1.0 | |
| better-sqlite3 | 13.2.0 | `engines.node` = `>=22`; dependency `node-addon-api ^8.0.0` (native module) |
| @electron/rebuild | 4.2.1 | |
| vitest | 5.1.2 | |
| @playwright/test | 1.66.0 | |
| electron-builder | 26.18.0 | `engines.node` = `>=14.0.0`; depends on app-builder-lib 26.18.0 |
| electron-updater | 6.8.11 | |
| zod | 4.6.7 | |
| @ghostery/adblocker-electron | 2.20.3 | peerDeps: electron `>11` |

### Electron dist-tags (`npm view electron dist-tags`)

- `latest`: 45.8.1
- `beta`: 46.0.0-beta.5, `alpha`: 46.0.0-alpha.16
- Supported major lines seen: 45-x-y (45.8.1), 44-x-y (44.13.2), 43-x-y (43.10.0), 42-x-y (42.11.18), 41-x-y (41.10.7)

### Bundled Chromium / Node version for Electron 45.8.1

NOT VERIFIED. `npm view electron` does not print the bundled Chromium or Node version. The `engines` field above is the npm package requirement only. To verify, check Electron's release notes or the `process.versions` output after installing (do not run install in this step).

## 3. Compatibility concerns

1. **better-sqlite3 native module.** It must be rebuilt against Electron's Node/ABI, normally with `@electron/rebuild` (or electron-builder's `npmRebuild`). It needs Python 3, make and a C++ toolchain on the build machine. Both gcc/g++ and python3 are present here, but the rebuild has NOT been run.
2. **Windows installer from Linux.** NSIS packaging through electron-builder from Linux needs wine for some steps. Wine is NOT installed on this host, so a Windows `.exe` cannot be produced here. Build the installer on Windows, or install wine first.
3. **Tailwind v4 vs v3.** Tailwind v4 (4.3.5 here) uses CSS-first configuration (`@import "tailwindcss"` plus `@theme` in CSS) and the `@tailwindcss/vite` plugin. The v3 `tailwind.config.js` and PostCSS setup do not apply. shadcn/ui setup must match the v4 flow.
4. **Major-version jumps to check before pinning.** typescript 7.0.2, vite 8.x, vitest 5.x and @playwright/test 1.66 are new majors relative to the common setups. Plugins such as electron-vite (6.0.0) and @vitejs/plugin-react (6.x) declare vite 8 compatibility, but the coding agent should confirm each works together before locking versions.
5. **Node engine floor.** Electron 45 and better-sqlite3 13 both need Node >= 22.12 / >= 22 for tooling. The local Node is 22.23.5, which satisfies this.
6. **Ad-blocker package.** @ghostery/adblocker-electron declares peer electron `>11`. Compatibility with Electron 45 is NOT VERIFIED.
7. **Electron WebContentsView.** The spec requires WebContentsView instead of iframes. Electron's WebContentsView API is not checked here; verify against the Electron 45 docs during implementation.
