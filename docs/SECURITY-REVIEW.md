# Phase 6 security review

Date: 2026-12-18. Scope: the source tree at the Phase 6 commits and the Linux `dist:dir` build. The Windows installer was not built or reviewed locally (no Windows, no wine in the container); it is built by `.github/workflows/build-windows.yml`. This is a self-review, not an independent audit.

## 1. Electron checklist (re-run)

Enforced by `tests/unit/security-audit.test.ts` (15 tests) unless noted.

| Item | Result |
|---|---|
| contextIsolation on, nodeIntegration off, sandbox on, webSecurity on, no `allowRunningInsecureContent` for all 5 view kinds (chrome, tab, overlay, panel, sidebar) | pass (source scan; sandbox is only skipped under `DEVBROWSER_TEST=1` when NOT packaged) |
| No `remote`, no `enableRemoteModule`, no `webviewTag`, no `eval`/`new Function`/`dangerouslySetInnerHTML` in app code | pass (banned-pattern scan) |
| IPC: every registered channel is in the contract, every payload has a strict zod schema, each channel has an access class and host list, preloads only expose their own class, only the 3 vault `ipcMain.on` channels exist | pass (enumeration test) |
| Sender validation on every handler | pass (reviewed; guard tests from earlier phases) |
| Navigation and window-open guards, permission handler, CSP on internal pages | pass |
| Internal protocol path traversal (`..`, encoded slash and backslash, absolute paths) | one bug found and fixed: `/a%2fb` resolved to `a/b`; raw `%2f` and `%5c` are now rejected |
| `devbrowser://settings/vpn` route was not served by the protocol handler | functional bug found and fixed |
| DEVBROWSER_TEST hooks (local control HTTP server, filter-list override) | disabled when packaged (`app.isPackaged`); the packaged smoke test asserts the port never opens |
| DEVBROWSER_SMOKE_QUIT | honoured only when packaged; it only writes `smoke-ok.json` and quits |

## 2. Fuses (packaged build)

Set through electron-builder `electronFuses`, verified by `scripts/verify-fuses.mjs` (passes on the Linux packaged binary; CI runs it on Windows):

RunAsNode off, EnableNodeOptionsEnvironmentVariable off, EnableNodeCliInspectArguments off, EnableEmbeddedAsarIntegrityValidation on, OnlyLoadAppFromAsar on, EnableCookieEncryption on, GrantFileProtocolExtraPrivileges off.

Not verified: that embedded ASAR integrity validation works with the Windows NSIS build (checked only by the CI install-smoke job once it runs).

## 3. Dependency audit

- `npm audit --omit=dev`: 0 vulnerabilities (runtime set: `@anthropic-ai/sdk`, `@ghostery/adblocker`, `better-sqlite3`, `electron-updater`, `zod`).
- Fixed by an exact-version `overrides` entry: `semver` 7.8.6 for `electron-updater` (runtime path).
- Open, high, dev-only: `tar` <= 8.0.1 (several symlink-extraction advisories) via `node-gyp` and `app-builder-lib`, both of which require tar 7. The fixed tar 8.x changed its extract API and breaks node-gyp 12.4.0 (`npm ci` fails while extracting Node headers), so an override to tar 8 was tried and REVERTED. It is a build-time tool that only extracts archives from nodejs.org and the npm registry; it is not shipped. Re-check when node-gyp supports tar 8.
- Open, dev-only (electron-builder chain: `glob`, `minimatch`, `semver` in `app-builder-lib`, `@electron/asar` and similar), moderate: ReDoS and glob-amplification advisories that need attacker-controlled patterns or ranges at build time. They are not shipped in the app. Fixing needs `npm audit fix --force` (breaking, downgrades electron-builder), so they are left open and listed here.
- Verified: `rm -rf node_modules && npm ci` succeeds locally (node-gyp downloads headers and configures; better-sqlite3 rebuild completes) after the tar override was removed.
- `electron`, `react`, `react-dom`, `lucide-react`, `zustand` moved to devDependencies (the renderer is bundled by Vite; Electron is supplied by the packager). Runtime attack surface of `node_modules` in the installer is therefore the five packages above.

## 4. Updates

electron-updater with the GitHub provider. The user must consent before download; nothing installs silently; `autoDownload`, `autoInstallOnAppQuit`, `allowPrerelease` and `allowDowngrade` are off; disabled in development. While builds are unsigned, `verifyUpdateCodeSignature` is false, so integrity relies on HTTPS to GitHub and the sha512 in `latest.yml`, with no publisher check. Whoever controls the GitHub repository or release assets (or a stolen token) can ship malicious code to every installed copy. See SECURITY.md section 10. Signing before public distribution is strongly recommended.

## 5. Packaging

asar on, better-sqlite3 `.node` unpacked, only `linux-x64` and `win32-x64` prebuilds kept, no sources, maps or docs in `files`. No secrets in the repo; signing is driven by CI secrets and environment variables only.

## 6. Open items

1. Unsigned installer and unsigned updates (owner decision; SmartScreen warning).
2. 12 moderate dev-only advisories (above).
3. No independent audit; no fuzzing beyond the zod strictness and IPC enumeration tests.
4. Windows installer, NSIS uninstall prompts, PowerShell VPN cleanup, ASAR integrity on Windows, and the real update flow are unverified until the owner runs docs/TESTING-WINDOWS.md Phase 6.
