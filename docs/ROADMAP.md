# DevBrowser Roadmap

Rules: phases are sequential; owner approves the start of each phase and any architecture change (spec section 17). A task is done only when its tests pass. "Env" column: C = verifiable in the Linux container (Node 22, xvfb), W = needs real Windows 10/11 x64, X = needs external account/key. End-of-phase report format (spec 21): completed features, changed files, tests executed, results, known issues, remaining tasks, run instructions.

## Phase 0 - Environment and skeleton (support agent + architect)
Tasks: pin versions (docs/ENVIRONMENT.md), init package, TypeScript strict configs (main/preload/renderer/shared), lint/format, Vitest, Playwright config, electron build tooling per approved D2, folder skeleton, import-boundary lint rule, CI workflow draft, fill DEVBROWSER.md "Commands".
Acceptance: `npm run typecheck`, `lint`, `test` pass on an empty app; Electron window opens under xvfb and loads `devbrowser://app` placeholder; production CSP test passes.
Tests: smoke e2e (launch, window title), config assertion test on WebPreferences factory.

## Phase 1 - Core browser (C, parts W)
Tasks:
1. Composition root, logger, AppError, IPC registry + contract + preload generator, single-instance lock.
2. Privileged `devbrowser://` scheme and asset handler; chrome UI shell (React, Tailwind, shadcn base, theme tokens, Zustand stores).
3. DB layer: connection, migration runner, migrations for tables used in this phase (browser_settings, workspaces seed, tabs, bookmarks, bookmark_folders, history, downloads, search_engines), repositories, backups.
4. BaseWindow + LayoutManager + overlay view; custom title bar. Spike first: popup overlay and shortcut handling with focus in page.
5. TabManager: create/close/activate/reorder/pin/duplicate/reopen closed, favicon/title/loading, drag-and-drop in strip, session snapshot, restore previous session, crash page.
6. Navigation: URL vs search resolution, search engines (default per D6), back/forward/reload/stop, find in page, zoom, fullscreen, context menu, security indicator and certificate info, error pages, external-link confirmation, popup policy.
7. Address bar autocomplete (history + bookmarks + search suggestions toggle).
8. Keyboard shortcuts (all in spec section 4) through CommandRegistry.
9. New Tab page (logo, search, speed dial, recent, bookmarks, workspace selector placeholder tied to Personal, date/time, background).
10. Bookmarks (CRUD, folders, search, HTML+JSON import/export), History (record, search, date filter, delete, clear), Downloads (will-download, progress, pause/resume/cancel, open, show in folder, history).
11. Incognito window basics may land in Phase 2; Ctrl+Shift+N stub is not shipped until implemented.
Acceptance: user can browse real HTTPS sites, open/close/reorder tabs, search from address bar, bookmark, see history, download a file, restore session after normal and forced kill; all listed shortcuts work with focus in page and in chrome UI; no Electron deprecation warnings at startup.
Tests:
- Unit: URL/search resolver table tests, tab manager state machine, repositories (in-memory SQLite), migration runner (empty to latest, checksum tamper, newer-version refusal), filename sanitizer, path containment, IPC registry (unknown channel, bad payload, wrong sender, wrong origin), zod schemas.
- Integration (C): migrations on file DB, session snapshot write/read, downloads against local HTTP test server, history recording with fake navigation events.
- E2E (C, xvfb): launch, open local test site (local HTTP server), tab create/close/switch, navigation, find, bookmark persistence across restart, history entry, download lifecycle, session restore after SIGKILL, leak check (process count after opening/closing 20 tabs), `window.devbrowser` undefined inside tab content, shortcuts through synthesized input.
- Manual (W): title bar/window controls, DPI scaling, Windows paths for downloads, shortcuts.

## Phase 2 - Privacy (C)
Status (2026-12-17): implemented in the container, committed locally, not pushed. Done: DevShield (own glue over `@ghostery/adblocker` 2.20.3, list validation/cache/versioning/rollback/ETag updates, custom lists and rules, global and per-site toggle, batched hourly aggregate stats, toolbar shield and popup), incognito windows (unique in-memory partition, nothing persisted, cleanup on close, violet UI), permission manager (7 kinds, per-origin decisions, prompt overlay, pop-up gating, settings page), `devbrowser://settings/privacy` and `/permissions` (clear data, GPC/DNT, ask-where-to-save). Not done: cosmetic filtering, third-party cookie blocking (not reliably available in Electron), HTTPS upgrade, WebRTC policy, search-suggestion toggle, matcher benchmark with the real EasyList, verification on Windows and against real list hosts (blocked in the container; the smoke test used hand-written fixtures served locally).
Original scope:
Tasks: `hardenSession` pipeline with single webRequest dispatcher; DevShield (per D3): list fetch/validate/parse/cache/version/rollback, EasyList + EasyPrivacy, custom lists and rules, global and per-site toggle, whitelist, statistics (in-memory plus batched `blocked_requests`), shield popup; incognito windows (in-memory partition, cleanup, no history/downloads/session/blocked logs); permission manager (handlers, prompts, per-site settings page, table `permissions`); privacy settings (clear browsing data, third-party cookie policy, HTTPS upgrade, WebRTC policy, search suggestion toggle); security guards audit (CSP, navigation, protocol).
Acceptance: test pages with known ad/tracker hosts are blocked and counted; allowlisted site loads them; invalid or hostile lists are rejected without breaking browsing; settings survive restart; incognito leaves no data on disk after close; permission decisions persist and are enforced.
Tests:
- Unit: filter parser (valid, invalid, exceptions, `$third-party`, `$domain`, oversize, ReDoS-style input), matcher correctness set, list validation, version/rollback, permission mapping, incognito cleanup logic.
- Integration (C): local server hosting "ad" and "tracker" fixtures, list served from local server (never executed), update flow (304 handling, bad hash, partial download), DB stats batching.
- E2E (C): blocked count in popup, per-site toggle reload, incognito cookie isolation from default partition, cleanup after window close (partition directory absent, no history rows), permission prompt allow/deny/remember using `getUserMedia` fake device flag (`--use-fake-device-for-media-stream`, test only), popup blocker.
- Performance: matcher benchmark with real EasyList (records ops/sec and memory; sets a regression budget).
- Honest scope: no claim of blocking all ads; unblocked fixtures documented.

## Phase 3 - Workspaces and DevVault (C for logic, W for DPAPI)
Status (2026-12-18): implemented in the container, committed locally, not pushed. Done: workspaces (create, rename, icon from a Lucide allowlist, colour from a fixed palette, switch, delete with an explicit move-or-delete choice, never the last one), saved tab sets per workspace restored lazily, bookmarks scoped to all workspaces or one, a per-workspace search engine, optional isolated workspaces on their own `persist:ws-<id>` partition (same session guards as the default one; storage cleared through session APIs on delete), switcher in the tab strip, Ctrl+Shift+1..9, settings page `devbrowser://settings/workspaces`, selector on the New Tab page. DevVault: AES-256-GCM, scrypt N=2^17, random data key wrapped by the password key and additionally by `safeStorage` when the OS offers it, recovery key, master password change, auto-lock (default 5 min, screen lock, suspend), CRUD and search, generator, strength meter, clipboard auto-clear, save-login prompt, exact-origin top-frame autofill with form-action check, CSV import, encrypted export, plaintext CSV export behind password re-entry, page `devbrowser://vault`. Verified under Xvfb with a scripted smoke test (see TESTING-WINDOWS.md for what remains). NOT verified: real Windows DPAPI (the container has no usable OS key store, so the KDF-only fallback was what ran), unlock timing on target hardware, Windows clipboard history, user switch. Not done: cross-origin iframe fill (refused by design), TOTP, custom fields, periodic backup files (only a 30-day reminder), independent crypto review, subdomain sharing.
Original scope:
Tasks: workspace CRUD/icon/color/switch/seed, saved tab sets, per-workspace bookmarks/settings, isolated partitions, delete with data wipe, switcher UI; DevVault per SECURITY.md section 4: header/KDF/wrap, recovery key flow, unlock UI with throttling, entries CRUD, search, generator (CSPRNG, rejection sampling, options), strength meter, auto-lock, clipboard clear, content-script form detection, origin-checked fill from chrome UI, save-password prompt, encrypted export/import, CSV import.
Acceptance: cookies set in isolated workspace A are not visible in B or default; vault file contains no plaintext secrets; autofill refuses wrong origin/iframe/http/form-action mismatch; locked vault exposes nothing; recovery key restores access; keys never reachable via renderer API.
Tests:
- Unit: crypto round trips and tamper tests, KDF param parsing/floors, nonce uniqueness, generator distribution/length/charset, strength meter, origin matcher table (lookalikes, ports, IDN/punycode, subdomains, userinfo tricks), clipboard clear compare logic, auto-lock timers (fake timers), workspace repository, partition naming.
- Integration (C): DB scan for plaintext after writing sentinel secrets (including WAL), export/import round trip, migration of vault header version, SecretStore with safeStorage unavailable (must refuse, no plaintext fallback).
- E2E (C): two isolated workspaces with local login test site (cookie isolation), delete workspace wipes partition, fill on matching origin, refuse on mismatched origin and cross-origin iframe, lock on idle.
- Manual (W, required before phase sign-off): DPAPI-backed safeStorage encrypt/decrypt across restart; behaviour after Windows user switch; clipboard history behaviour documented; unlock timing of KDF on target hardware class.
- Security review gate (SECURITY.md section 10). Independent crypto review recommended.

## Phase 4 - DevAI and DevTranslate (C for logic; X for real calls)
Status: IMPLEMENTED in the container, awaiting the owner's verification with real keys. Provider adapters (Anthropic via the official SDK; OpenAI and Gemini via REST), DevAI sidebar, page actions with a consent overlay, DevTranslate (Google Cloud Translation, LibreTranslate, AI translation), history, settings pages and tests are done. Verified in the container against local mock servers only; no real provider call was made. The adapters for OpenAI, Gemini, Google Translate and LibreTranslate are NOT VERIFIED against the live APIs. Local models stay roadmap text (no provider ships).
Tasks: provider interface + OpenAI/Anthropic/Gemini adapters (streaming, abort, error mapping, model list from provider), local provider interface stub (typed, not shipped as feature), key storage UI, ConsentService + payload preview, page/selection extractor with sanitization, prompt builder with untrusted framing, side panel UI (chat, history, model selector, copy, clear, new, loading/error/cancel/retry), conversation persistence, features list (summarize, analyze selection, Q and A, explain code, extract structured data, translate, research); DevTranslate: detection, page and selection translation via content script (textContent only), original view restore, target language selector (8 languages), history (`translation_history` per D13), provider adapters per D7, settings.
Acceptance: with a real key the assistant streams a response and can be cancelled; without a key the panel shows "not configured" and no fake output; each failure class (401, 429, 5xx, timeout, offline, aborted, malformed stream) produces a distinct, retryable UI state; consent blocks sending until granted; translated page can be reverted; no fabricated translation on provider failure.
Tests:
- Unit: adapter request building and stream parsing against recorded protocol fixtures (fixtures are test data of the protocol format, not product behaviour; they must be captured from real API docs/responses, not invented), error mapping, consent state machine, extractor sanitization (hidden text removal, password fields excluded, size cap), markdown sanitizer (script, javascript: links, remote images), prompt builder (page content never in system role), translate chunking/ordering.
- Integration (C): adapters against a local mock HTTP server for failure modes only (clearly labelled test double, never used outside tests).
- E2E (C): panel states with no provider; consent flow; prompt-injection test page (hidden instructions, exfil markdown image) results in no remote image fetch and no state changes.
- Manual (X): real calls to each configured provider, real translation provider, owner supplies keys. Phase acceptance on these items is "verified by owner with their keys", otherwise recorded as unverified.

## Phase 5 - DevVPN (W and X, cannot be completed in container)
Tasks: provider interface, VpnManager (state machine: disconnected, connecting, connected, reconnecting, disconnecting, error), Windows RAS adapter per approved D8 (profile create/remove, connect/disconnect, status polling from OS, error codes), CredentialManager via SecretStore, status monitor with events, profile UI, connection info (what the OS reports), documented provider limitations, optional egress-IP verification (opt-in), failure handling (bad creds, unreachable server, drop mid-session), cleanup of created system entries on profile delete/uninstall.
Acceptance: on real Windows with a real provider account, connect produces an OS-level connected tunnel and verified egress change; disconnect restores; failure scenarios produce correct states. **Not marked complete without these tests. If the owner has no provider/server, Phase 5 remains "implemented, unverified".**
Tests:
- Unit (C): state machine, command builders (argument arrays, input validation, injection attempts), output parsers against real Windows command output samples captured on Windows, credential handling (never in logs/args), reconnect logic with fake clock.
- Integration (C): adapter against a fake `execFile` runner for error paths (test double only).
- Manual (W+X): connect/disconnect/drop network/wrong password/server down/sleep-resume, Windows 10 and 11, admin vs non-admin.

## Phase 6 - Production (C for most, W for installer)
Tasks: performance pass (startup time, memory per tab, discard policy, filter matching, DB queries with EXPLAIN, lazy module init), security review (checklist re-run, fuses, dependency audit, packaged-build CSP, IPC fuzz), full unit/integration/e2e suites, electron-builder NSIS x64 (+ portable if practical), icon, desktop and Start Menu shortcuts, uninstaller, version metadata, electron-updater with signature verification per D11, code signing preparation, crash/restart tests, documentation finalization (README, user guide, limitations, test report).
Acceptance: installer installs, launches, upgrades in place, uninstalls cleanly (user data handling choice documented), shortcuts work, update from N to N+1 works with signed feed; all suites green; documented performance numbers; known issues list honest.
Tests:
- Automated (C): suites above, bundle analysis, startup benchmark in container (relative only), packaged-app smoke via unpacked build (`--dir` target) under xvfb, fuse verification script on the packaged binary.
- Manual (W, required): install/uninstall/upgrade on clean Windows 10 and 11 VMs, SmartScreen behaviour, shortcuts, file associations if any, auto-update, DPI/multi-monitor, antivirus false-positive check, vault and VPN regression.
- Build note: producing the NSIS installer on Linux may require wine or a Windows CI runner (GitHub Actions `windows-latest` if D10 = GitHub); until built and tested on Windows the installer is "unverified".

## Cross-phase gates
- Previously working features stay covered by regression tests (spec rule 11).
- Each phase ends with a written report in `docs/reports/phase-N.md` listing items required by spec section 21.
- Open decisions in DEVBROWSER.md must be resolved before the phase that depends on them: D1-D2, D4, D6, D12 before Phase 0/1; D3 before Phase 2; D5, D9 before Phase 3; D7 before Phase 4; D8 before Phase 5; D10, D11 before Phase 6 (D10 earlier if CI wanted).
