# DevBrowser

> Browse privately. Work smarter. Stay secure.

Privacy-focused, AI-assisted desktop browser for Windows 10/11 x64, built on Electron (Chromium). Source of truth for requirements: `SPEC.md` (read-only). Detail docs: `docs/ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/SECURITY.md`, `docs/ROADMAP.md`, `docs/ENVIRONMENT.md` (written by the support agent).

Status: Phase 1A (core browser shell) and Phase 1B (SQLite with migrations, session restore, history, bookmarks, downloads, address-bar autocomplete overlay, New Tab page) implemented and smoke-tested under Xvfb on Linux; Windows-specific behaviour is NOT verified. Phases 2-6 are not started. Nothing else in this document describes working software until the matching roadmap acceptance criteria are tested.

---

## 1. Requirements summary

Deliver a real browser (not a demo): WebContentsView-based tabs, workspaces with session isolation, content blocking (DevShield), AI assistant (DevAI), local password manager (DevVault), VPN integration (DevVPN), translation (DevTranslate), bookmarks, history, downloads, incognito, permissions, reader mode, screenshots, dark-first UI, SQLite persistence, NSIS installer for Windows x64.

Hard rules from the spec that shape every design choice:
- Electron `WebContentsView` for page content. No `<webview>`, no iframes, no deprecated `BrowserView`.
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, strict CSP, validated IPC, no raw DB access from renderers, vault keys never leave main.
- No fake functionality: no fake translations, AI replies, VPN IP changes, or API keys. Missing provider or credentials means a visible "not configured" state.
- Features are "complete" only when tested (spec section 18, 20).

## 2. Stack (versions pinned at environment init, see `docs/ENVIRONMENT.md`)

Electron (latest stable at init; exact version to be verified, not assumed), React, TypeScript strict, Vite, Tailwind CSS, shadcn/ui, lucide-react, Zustand, SQLite (driver: OPEN DECISION D1), Electron `safeStorage`, Vitest, Playwright, electron-builder, zod (IPC and settings validation; justified: single schema source for runtime validation and types).

## 3. Modules, responsibilities, interfaces

Rule: each module is a main-process service class behind an interface, created in a composition root (`electron/main/app.ts`). Modules talk through interfaces and an in-process typed event bus, never by importing each other's internals. The renderer reaches modules only through the typed IPC contract (`shared/ipc/contract.ts`). Renderer-side Zustand stores are caches of main-owned state, not sources of truth (exception: ephemeral UI state).

| # | Module | Runs in | Responsibility | Public interface (main) | Renderer surface |
|---|---|---|---|---|---|
| 1 | Browser Core | main | App lifecycle, windows (BaseWindow), layout of chrome vs. page views, navigation, URL/search resolution, find, zoom, fullscreen, context menus, external-link handling, security info, internal `devbrowser://` pages, global guards | `BrowserCore.openWindow({incognito})`, `navigate(tabId,input)`, `resolveInput(text)->{kind:url\|search,url}`, `find`, `zoom`, `getSecurityInfo(tabId)` | address bar, toolbar, menus, find bar, security popup |
| 2 | Tab Manager | main | Tab lifecycle, ordering, pin, duplicate, drag-reorder, closed-tab stack, discard/restore of inactive tabs, session snapshot and crash recovery | `TabManager.create/close/activate/move/pin/duplicate/reopenClosed/discard`; events `tab:created/updated/closed/activated` | tab strip store |
| 3 | Workspace Manager | main | Workspace CRUD, icon/color, switching, saved tab sets, partition assignment, per-workspace prefs | `WorkspaceManager.list/create/rename/delete/switch/saveTabs/restore`; `sessionFor(workspaceId)` | switcher, workspace settings |
| 4 | DevShield | main | Request filtering via `session.webRequest`, filter-list fetch/validate/parse/cache/version, custom rules, per-site and global toggles, stats | `Shield.attach(session)`, `isEnabledFor(host)`, `setSiteMode`, `updateLists()`, `getStats(tabId\|global)` | shield popup, settings |
| 5 | DevAI | main (adapters, keys) + renderer (panel UI) | Provider adapters (OpenAI, Anthropic, Gemini; local later), consent gate, page/selection extraction, prompt assembly, streaming, cancel/retry, conversation storage | `AiService.send({conversationId,input,context}) -> stream`, `cancel(id)`, `listProviders/testProvider`, `ConsentService.request/revoke` | side panel (chat, history, model select) |
| 6 | DevVault | main only | Master password, key derivation/wrapping, entry CRUD (encrypted), generator, strength, autofill matching, auto-lock, clipboard clearing, encrypted import/export | `Vault.unlock/lock/status`, `entries.*` (returns plaintext secrets only on explicit reveal/copy/fill), `Autofill.candidates(frameOrigin)`, `fill(tabId,entryId)` | unlock screen, entry list/editor, generator |
| 7 | DevVPN | main | Provider adapter interface, Windows VPN adapter (RAS), connection manager, credential manager (safeStorage), status monitor. Independent of Browser Core | `VpnProvider.connect/disconnect/status/listServers`, `VpnManager`, events `vpn:status` | status chip, profiles UI |
| 8 | DevTranslate | main (providers, keys) + content script | Language detection, page/selection translation, original view, target prefs, history, provider adapters | `TranslateService.detect/translateText/translatePage/restore`, `TranslationProvider` | translate bar, settings |
| 9 | Bookmark Manager | main | Bookmarks and folders CRUD, search, import/export (HTML Netscape + JSON) | `BookmarkService.*` | bookmarks bar, manager page |
| 10 | History Manager | main | Visit recording (never incognito), search, date filter, delete, clear, address-bar suggestions | `HistoryService.record/search/delete/clear/suggest` | history page |
| 11 | Download Manager | main | `will-download` handling, progress, pause/resume/cancel, open/show-in-folder, persistence, path safety | `DownloadService.*`; events `download:updated` | downloads panel/page |
| 12 | Privacy Manager | main | Permission policy store and handlers, clear-browsing-data, incognito session cleanup, third-party cookie/fingerprint settings, HTTPS upgrade policy | `PermissionService.decide/get/set`, `PrivacyService.clearData(scope)` | site settings, privacy page |
| 13 | Settings Manager | main | Typed, validated key/value settings (global and per-workspace), search engines, theme | `SettingsService.get/set/subscribe` | settings pages |
| 14 | Update Manager | main | electron-updater check/download/install flow, signature verification, channel | `UpdateService.check/download/install` | update banner |

Cross-cutting infrastructure (not in the 14): `database/` (connection, migrations, repositories), `electron/main/ipc/` (registry, validation, sender checks), `electron/main/security/` (guards, CSP, protocol), `shared/` (zod schemas, types, constants), logging.

## 4. Process split at a glance

- Main process: all privileged logic, all network for AI/translate/VPN/filter lists, DB, keys.
- Chrome UI renderer (React): tab strip, toolbars, panels. Preload exposes a minimal typed API.
- One WebContentsView per tab: untrusted web content, sandboxed, with a tiny content-script preload (no exposed main-world API).
- Internal pages (`devbrowser://newtab`, settings, history...): separate renderer entries, dedicated narrower preload.

See `docs/ARCHITECTURE.md`.

## 5. Phase plan

| Phase | Scope | Acceptance (summary) |
|---|---|---|
| 0 | Environment init, skeleton, CI scripts | App window opens under xvfb, unit tests run |
| 1 | Core browser: window, WebContentsView tabs, navigation, address bar, new tab, bookmarks, history, downloads | Browse real sites, basic features work, tested |
| 2 | DevShield, filter lists, incognito, permissions, privacy settings | Rules block requests in tests, settings persist across restart |
| 3 | Workspaces, session isolation, DevVault, generator, secure autofill | Cookies isolated between isolated workspaces, vault ciphertext only on disk, origin checks tested |
| 4 | DevAI, DevTranslate | Works with real configured provider; correct error states without one |
| 5 | DevVPN | Real tunnel verified on Windows with a real provider account; not marked complete otherwise |
| 6 | Hardening, perf, full test pass, NSIS installer, updates, docs | Installer installs/uninstalls on real Windows 10/11 |

Details, tasks, and test lists: `docs/ROADMAP.md`.

## 6. Commands

Install (exact pins from `docs/VERSIONS.md`; never `--force` / `--legacy-peer-deps`):

```
npm install --no-audit --no-fund
```

```
npm run dev          # electron-vite dev server + Electron with HMR
npm run build        # electron-vite build -> out/main, out/preload, out/renderer
npm start            # electron-vite preview: run the built app
npm run typecheck    # tsc --noEmit for node (electron, shared, tests) and web (src) projects
npm test             # vitest run (unit tests in tests/unit)
npm run test:watch   # vitest in watch mode
npm run rebuild      # electron-rebuild for better-sqlite3 (normally unnecessary, see below)
```

`better-sqlite3` 13.2.0 publishes no prebuilt binaries, so `npm install` compiles it from source with node-gyp on every platform (on Windows this needs Visual Studio Build Tools, see the README). Because it is N-API, one compiled binary works in both plain Node (Vitest) and Electron. `npm install` then runs `scripts/postinstall.mjs`: a non-fatal `electron-rebuild` of `better-sqlite3`, then a check that the module loads in Node. Set `DEVBROWSER_SKIP_REBUILD=1` to skip the rebuild step. Unit tests use in-memory SQLite databases (`openMemoryDatabase()` in `database/index.ts`).

Internal pages (`devbrowser://history` etc.) are served from `out/renderer`; under `npm run dev` run `npm run build` once first.

Not available yet: `test:e2e` (Playwright, later phase), `dist:win` (electron-builder NSIS, Phase 6).

Linux container smoke test (no display; uses xvfb; `--no-sandbox` is allowed ONLY here because the container runs as root, and `DEVBROWSER_TEST=1` is required so `app.enableSandbox()` does not override it; the variable is honoured only when `!app.isPackaged`, a packaged build always enables the sandbox):

```
npm run build
DEVBROWSER_TEST=1 xvfb-run -a -s "-screen 0 1280x900x24" npx electron . --no-sandbox --disable-gpu --user-data-dir=/tmp/db-test
# add --remote-debugging-port=9333 to drive the UI via CDP (CDP key events skip before-input-event; use real X key events, e.g. python-xlib XTest, to test shortcuts)
# data lives in <user-data-dir>/devbrowser.db; downloads go to app.getPath('downloads')
```

## 7. Technical risks

Environment facts first (honest statement): development runs in a Linux cloud container (Node 22) with no display; the target is Windows 10/11 x64. The following **cannot be fully verified here** and must be tested on real Windows before being called done:
- `safeStorage` on Windows uses DPAPI; on Linux it uses libsecret/kwallet or a plaintext-ish `basic_text` fallback. Container tests only prove our code path and fallback handling, not DPAPI behaviour.
- Windows VPN/RAS integration (PowerShell VpnClient cmdlets, `rasdial`, RAS phonebook).
- NSIS installer build, install, upgrade, uninstall, shortcuts, code signing (cross-building NSIS on Linux may need wine; unverified, treat as unavailable).
- Windows-specific behaviour: window controls overlay/titlebar, DPI scaling, path rules (reserved names, MAX_PATH, case-insensitivity), clipboard history, Defender/SmartScreen prompts.
- Running Electron in the container needs xvfb and typically `--no-sandbox` (root, no SUID sandbox). That flag is for test runs only and must never ship; it means container E2E does not validate sandbox behaviour.

External dependencies that must never be faked: a VPN needs a real provider account and server; AI needs real OpenAI/Anthropic/Gemini keys; translation needs a real provider key (or self-hosted service). Without them these features ship in a "not configured" state and their phase criteria stay unmet.

Ranked risks:

| # | Risk | Impact | Mitigation |
|---|---|---|---|
| R1 | Windows-only features unverifiable in the container (DPAPI, VPN, installer) | Vault and VPN claims could be wrong | Abstract behind interfaces, unit-test with fakes at the boundary only (fakes never in product), maintain a manual Windows test checklist, require real-Windows sign-off before Phase 3 vault, Phase 5, Phase 6 completion |
| R2 | Native modules (SQLite driver, argon2) must be built for the Electron ABI and for win32-x64, not the container's Node 22 | Build failures, runtime ABI mismatch | better-sqlite3 13.2.0 ships no prebuilds, so it is compiled from source (node-gyp, needs MSVC + Windows SDK on Windows); N-API keeps one binary valid for Node and Electron; verify the Electron build with `npm run rebuild` on win32-x64; decision D1/D5 weighs this |
| R3 | Native `WebContentsView` layering: HTML overlays (menus, dropdowns, shield popup, autocomplete) render under native page views; side panel resizing; focus and shortcut handling split between chrome view and page views | UI bugs, broken Ctrl+L/Ctrl+T when page has focus | Main-owned layout manager, top overlay view for popups, `before-input-event` shortcut interception on every tab view, early spike in Phase 1 |
| R4 | Content blocking limits: Electron has `webRequest` only (no declarativeNetRequest for web pages, one listener per event per session), no cosmetic filtering built in, no service-worker/WebSocket-perfect coverage; EasyList syntax is large | Cannot block "all" ads; perf cost; false positives breaking sites | Never claim complete blocking; indexed matcher; per-site allowlist; D3 engine decision; benchmark in Phase 2 |
| R5 | Vault design mistakes (key handling, autofill to wrong origin, plaintext leakage in JS memory/logs/crash dumps, clipboard history) | Credential theft | Crypto design in `docs/SECURITY.md`, versioned format, third-party crypto review before calling it production, no custom primitives, tests for origin matching |
| R6 | AI prompt injection and data exfiltration via page content | Private data sent to providers or manipulated output | Consent gate, untrusted-data framing, read-only AI (no tools in v1), sanitized output rendering, no remote image loads |
| R7 | Memory and crash handling: `WebContentsView` webContents are not auto-destroyed on removal (must close explicitly); renderer crashes; leaked listeners | RAM growth, zombie processes | Tab lifecycle owner, tests for create/close leak (process count), discard policy, `render-process-gone` handling |
| R8 | Playwright support for Electron is via experimental `_electron`; cannot test `WebContentsView` page contents the same way as normal pages; xvfb required | Weak E2E coverage | Drive via main-process test hooks (test build only) plus CDP/`webContents` evaluation; keep E2E list modest; supplement with manual Windows checks |
| R9 | Electron/Chromium security update cadence (new major roughly every 8 weeks, only the latest few majors supported) | Shipping known-vulnerable Chromium | Update policy in SECURITY.md, CI check for Electron age, auto-update channel |
| R10 | Scope: 14 modules in six phases is very large | Quality collapse | Strict phase gates, owner approval at each phase, small vertical slices |

## 8. DECISIONS (approved)

Approved by the project owner on 2026-12-17, exactly as recommended. Each entry lists the chosen option; the trade-off text is kept short. Where a decision carries a condition, the condition is stated.

### D1. SQLite driver: APPROVED by owner on 2026-12-17
- Chosen: A. `better-sqlite3`. Native module: no prebuilt binaries exist, so it is compiled from source on install (Windows needs Visual Studio Build Tools); N-API, so the compiled binary works for both Node and Electron; `asarUnpack` for the `.node` file. All access behind a repository layer so B (`node:sqlite`) can be swapped in later.

### D2. Build tooling: APPROVED by owner on 2026-12-17
- Chosen: A. `electron-vite` (main/preload/renderer, multi-page renderer entries). Trade-off: single-maintainer risk.

### D3. Ad-block engine: APPROVED by owner on 2026-12-17
- Chosen: C. Hybrid: `@ghostery/adblocker` core matcher with our own Electron glue, single `webRequest` dispatcher.
- Condition: applies only if verification passes (see `docs/VERSIONS.md`). Fallback: A (own matcher) with a limited rule subset first.

### D4. Tailwind version: APPROVED by owner on 2026-12-17
- Chosen: A. Tailwind v4 (CSS-first config, Vite plugin).
- Condition: confirm shadcn/ui CLI compatibility at init.

### D5. Vault password KDF: APPROVED by owner on 2026-12-17
- Chosen: A. scrypt (`node:crypto`), N=2^17, r=8, p=1, per-vault random salt. KDF id and parameters stored in the vault header to allow later migration to Argon2id.

### D6. Default search engine: APPROVED by owner on 2026-12-17
- Chosen: A. DuckDuckGo as default; Brave, Google, Bing selectable. Search suggestions are network calls: opt-in toggle, default off or clearly disclosed.

### D7. Translation provider(s): APPROVED by owner on 2026-12-17
- Chosen: C (Google Cloud Translation) as the first real provider behind the adapter interface, plus D (LibreTranslate, self-host) behind the same interface; A (LLM via DevAI adapters) as optional second provider. Uzbek coverage is a hard filter. Owner must supply the account/key.

### D8. VPN approach for v1: APPROVED by owner on 2026-12-17
- Chosen: A. Windows built-in VPN (RAS) profiles via PowerShell `Add-VpnConnection`/`rasdial`. Optional C labeled "Proxy" (browser traffic only). B and D later through the adapter interface. No kill switch in v1.

### D9. Password-vault recovery model: APPROVED by owner on 2026-12-17
- Chosen: C. Recovery key (random 256-bit, shown once) plus periodic encrypted backup export reminders.

### D10. Git hosting: APPROVED by owner on 2026-12-17
- Chosen: GitHub private repository (works with `gh` CLI and GitHub Actions `windows-latest` runners).

### D11. Auto-update hosting and code signing: APPROVED by owner on 2026-12-17
- Chosen: GitHub Releases as update feed for v1. Code-signing certificate purchase remains an owner decision; unsigned builds trigger SmartScreen warnings.

### D12. Package manager: APPROVED by owner on 2026-12-17
- Chosen: npm.

### D13. Additional tables beyond the spec's 19: APPROVED by owner on 2026-12-17
- Chosen: approve `schema_migrations` and `translation_history` (see `docs/DATABASE.md`, Supplementary). Password-vault header stored as a row in `password_vault`.

### D14. Internal page scheme and Chrome UI loading: APPROVED by owner on 2026-12-17
- Chosen: `devbrowser://` custom privileged scheme (not `file://`).

### D15. Telemetry: APPROVED by owner on 2026-12-17
- Chosen: no telemetry in v1. Crash reporting off unless the owner opts in.
