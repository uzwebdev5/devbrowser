# DevBrowser Architecture

Status: design. API names reflect my knowledge of Electron; items marked **[verify]** must be checked against the installed Electron version's docs before use (spec section 2: verify before implementation).

## 1. Process model

```mermaid
flowchart LR
  subgraph Main["Main process (Node, privileged)"]
    CORE[Browser Core / LayoutManager]
    TM[TabManager]
    WS[WorkspaceManager]
    SES[SessionManager]
    SH[DevShield]
    V[DevVault]
    AI[DevAI]
    TR[DevTranslate]
    VPN[DevVPN]
    DB[(SQLite via repositories)]
    IPC[IPC Registry: allowlist + zod + sender check]
  end
  subgraph Chrome["Chrome UI renderer (React, devbrowser://app)"]
    UI[Tab strip, toolbar, address bar, panels]
  end
  subgraph Overlay["Overlay renderer (popups/menus)"]
    OV[Dropdowns, shield popup, autocomplete]
  end
  subgraph Tabs["Per-tab WebContentsView (sandboxed, untrusted)"]
    T1[Tab 1 + content-script preload]
    T2[Tab N]
  end
  subgraph Internal["Internal pages (devbrowser://newtab, settings, history...)"]
    NT[React entries + internal preload]
  end
  UI <-->|typed IPC| IPC
  OV <-->|typed IPC| IPC
  NT <-->|typed IPC, narrower contract| IPC
  T1 -.->|minimal contentscript channels, origin-checked| IPC
  IPC --> CORE & TM & WS & SH & V & AI & TR & VPN
  CORE & TM & WS & SH & V & AI & TR & VPN --> DB
```

| Process | Privilege | Preload | Notes |
|---|---|---|---|
| Main | full Node | n/a | Only place with DB, keys, network for AI/translate/lists/VPN, filesystem |
| Chrome UI renderer | none (no Node) | `chrome-preload` exposing `window.devbrowser` typed API | Loaded from `devbrowser://app/` in prod, Vite dev server in dev only |
| Overlay renderer | none | same preload, smaller contract | Separate view so HTML can draw above native page views |
| Tab views | none, untrusted | `tab-preload` (content-script): no `contextBridge` exposure to page main world; uses `ipcRenderer.send` on 3 allowlisted channels | `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity` default |
| Internal pages | none | `internal-preload` per page group (newtab, settings) | Only reachable on `devbrowser://` origin; never exposed to http(s) origins |

Windows: use `BaseWindow` (**[verify]** available in current Electron; introduced to host `WebContentsView`s without a default web contents) and add children with `win.contentView.addChildView(view)`. Fallback if BaseWindow limitations appear: `BrowserWindow` plus `win.contentView.addChildView`. Do not use `BrowserView` (deprecated), `<webview>`, or iframes.

## 2. Window layout: React UI plus WebContentsViews in one window

Native `WebContentsView`s are composited above the window's own web contents; HTML cannot draw over them. So the window is a stack of views, owned by `LayoutManager` in main:

```
BaseWindow.contentView (bottom to top, z-order = child add order)
  1. chromeView   WebContentsView  full window; React draws tab strip, toolbar, side panels; leaves a transparent hole where page content sits
  2. tabView(s)   WebContentsView  only the active one is attached, bounds = content rect
  3. sidePanelView (optional) WebContentsView  right-side AI/bookmarks panel (own renderer entry), bounds = right strip
  4. overlayView  WebContentsView  transparent, covers window while a popup/menu is open, else removed/zero-size
```

- Bounds are computed in main from layout inputs reported by chrome UI (`layout:insets {top, left, right, bottom}` — toolbar height varies with bookmarks bar, find bar, sidebar width). Main applies `view.setBounds` on window `resize`, `maximize`, fullscreen, DPI change. Single source of truth for geometry = LayoutManager; renderers never compute screen coordinates for views.
- Popups (menus, address-bar autocomplete, DevShield popup, permission prompts): chrome UI asks main to `overlay:open {kind, anchorRect, props}`. Main attaches overlayView on top, forwards props, and removes it on `overlay:close`, on Escape, on blur, or on outside click (overlay full-size transparent area receives clicks and closes). Alternative considered: shrink tab view while popup is open (jank, rejected).
- Fullscreen (HTML5 fullscreen): tab view fills the window; chromeView hidden; exit on Esc handled by `enter-html-full-screen`/`leave-html-full-screen` events.
- Focus: page views take keyboard focus; chrome shortcuts must work anyway. Register shortcuts in main through `webContents.on('before-input-event')` on every tab view, chrome view and overlay view, plus menu accelerators; dispatch to one `CommandRegistry`. Avoid `globalShortcut` (system-wide, wrong).
- Title bar: custom frameless (`titleBarStyle: 'hidden'` with `titleBarOverlay` on Windows **[verify]**) so React renders tabs in the title area; draggable regions via `-webkit-app-region: drag`. Windows snap layouts and system buttons depend on overlay: test on real Windows.
- Incognito window = separate BaseWindow with same structure and a distinct visual treatment.

## 3. Tab manager

State per tab (main-owned, `TabRecord`): `id`, `windowId`, `workspaceId`, `partition`, `url`, `title`, `faviconUrl`, `loading`, `canGoBack`, `canGoForward`, `pinned`, `audible`, `muted`, `zoom`, `security {kind: secure|insecure|internal|error, certInfo?}`, `discarded`, `lastActiveAt`, `openerTabId?`, `incognito`.

- Each tab owns exactly one `WebContentsView` (created lazily) built by `TabViewFactory` with the hardened `webPreferences` (see SECURITY.md) and the session for its partition.
- Creation: `create({url, workspaceId, activate, openerTabId})` -> allocate id, create view, attach WebContents event listeners (`did-start-loading`, `did-stop-loading`, `page-title-updated`, `page-favicon-updated`, `did-navigate`, `did-navigate-in-page`, `render-process-gone`, `audio-state-changed`, `context-menu`, `found-in-page`, etc. **[verify]** names), load URL. Emit `tab:created`.
- Close: remove view from contentView, remove listeners, call `webContents.close()` **[verify]** (webContents of a removed view is not destroyed automatically; explicit close is required to avoid leaks), push `{url, title, position, navHistory[last 10]}` onto closed-tab stack (non-incognito only, cap 25), emit `tab:closed`. Activate neighbor by opener-then-recent rule.
- Activate: detach current view, attach target (re-create if discarded), `focus()`, update layout. Switching must not reload.
- Reorder/drag: chrome UI sends `tab:move {tabId, toIndex}`; drag-out-to-new-window = `tab:detach` (Phase 1 stretch; transfers URL only, not live view, in v1).
- Pin: pinned tabs sorted first, not closable by Ctrl+W without confirm, exempt from discard.
- Duplicate: new tab same URL (+ nav history via `navigationHistory.restore` **[verify]**, else URL only).
- Restore closed: pop stack. Restore previous session: see crash recovery.
- Popups: `setWindowOpenHandler` on each tab: allowed (user-gesture `target=_blank`, window.open from gesture) -> new tab with `openerTabId`, action `deny` for the native window and we create our own tab; blocked popup -> badge in address bar, recorded in permissions (`popups`). Never create unmanaged BrowserWindows from web content.
- Zoom: `webContents.setZoomLevel` per origin; persisted per host in settings (Chromium partitions zoom by host in the session already; we persist only if we reset it). **[verify]** behaviour under custom partitions.
- Find: `webContents.findInPage` / `stopFindInPage`, results via `found-in-page`.

### Inactive tab resource management
Policy (settings-controlled, defaults conservative):
1. Background: `backgroundThrottling` stays true (default) for hidden views; detached views are throttled by Chromium. Do not set false.
2. Discard (free renderer, keep tab entry): after N minutes (default 30) inactive AND system memory pressure OR tab count over threshold. A tab is **never** discarded if: active, pinned, audible, downloading/uploading, has an open permission use (camera/mic/screen share), has unsaved form input (detected by content script `beforeunload` / dirty-form flag), is in a DevTools session, or is the only tab of a window. Spec: "do not silently destroy active sessions".
3. Discard action: persist `{url, title, favicon, scroll?, navHistory}` to `tabs`, `webContents.close()`, set `discarded=true`, show dimmed tab. Cookies/storage live in the session partition, so login state survives; only in-memory page state is lost. Discarded tabs are visibly marked; reload on activation.
4. Cap: configurable max live renderer count; show a hint rather than silently dropping when exceeded.
5. Measurement: `app.getAppMetrics()` per-process memory sampled every 60 s only while window visible; no background polling otherwise.

## 4. Session / partition model

| Context | Electron session | Persistent | Notes |
|---|---|---|---|
| Chrome/internal UI | `session.fromPartition('persist:devbrowser-ui')` **[verify naming]**, serves `devbrowser://` | yes (not user data) | Never used for web content. Do not use `session.defaultSession` for browsing |
| Default browsing (non-isolated workspaces) | `persist:default` | yes | Shared by all workspaces with `isolated=0` |
| Isolated workspace `<id>` | `persist:ws-<id>` | yes | Own cookies, localStorage, IndexedDB, cache, permissions decisions in our DB keyed by workspace |
| Incognito window | `incognito-<uuid>` (no `persist:` prefix = in-memory) | no | One per incognito window; on window close: `clearStorageData()`, `clearCache()`, `clearAuthCache()`, `closeAllConnections()` **[verify]** then drop reference. Never written to history, downloads history, blocked_requests rows, tabs, session restore, AI conversation storage (unless user opts in), translation history |

- `SessionManager.get(partitionName)` is the only factory; on first use of a session it runs `hardenSession(session)` once: permission request/check handlers, `setDevicePermissionHandler`, `setDisplayMediaRequestHandler`, certificate-error policy, `webRequest` single dispatcher (Shield + HTTPS-upgrade + header policy), download handler `will-download`, user agent policy (strip Electron token so sites work: `session.setUserAgent`), spellcheck, `setPermissionRequestHandler` default deny.
- A workspace chooses `isolated` at creation; changing it later moves no data (documented; tabs reopen under the new partition).
- Deleting an isolated workspace: confirm, close its tabs, `session.clearStorageData()`, `clearCache()`, then remove partition directory on next start (partition dir lives in userData `Partitions/ws-<id>`; deletion while in use is unsafe **[verify]**).
- Cookies are never copied between partitions.
- Per-workspace proxy/VPN: out of scope; VPN is system level.

## 5. Typed IPC design

Goals: no arbitrary channel access, every payload validated at runtime, requests and event streams both typed, sender authenticated.

### Contract
`shared/ipc/contract.ts` is the single source of truth:

```ts
// sketch, not final code
export const invokeContract = {
  'tabs:create':   { req: z.object({ url: z.string().max(8192).optional(), workspaceId: Id.optional(), activate: z.boolean().default(true) }),
                     res: TabDto, access: ['chrome'] },
  'vault:unlock':  { req: z.object({ password: z.string().min(1).max(1024) }), res: VaultStatus, access: ['chrome'] },
  ...
} as const;
export const eventContract = {
  'tabs:updated':   { payload: TabDto, access: ['chrome','overlay'] },
  'ai:stream':      { payload: z.object({ requestId: Id, delta: z.string().optional(), done: z.boolean().optional(), error: ErrorDto.optional() }), access: ['chrome','sidepanel'] },
} as const;
```
Naming: `domain:action`, kebab-free, lowercase. Channels exist only if declared. `access` lists which **surface** may call (chrome, overlay, sidepanel, internal:newtab, internal:settings, contentscript).

### Main side
`IpcRegistry.handle(channel, handler)`:
1. Channel must be in `invokeContract` (compile-time via types, runtime via map lookup).
2. Identify the sender: `event.sender` must be a registered webContents with a known `surface` (WeakMap populated at view creation). Unknown sender -> reject.
3. Check `event.senderFrame` (**[verify]** property) is the main frame, and its URL origin equals the surface's expected origin (`devbrowser://app` etc.). Subframes of web pages and navigated-away views are rejected. (Check at call time, not just at creation, because a view can navigate.)
4. `access` includes surface; else reject.
5. `zod.parse(payload)` (strict objects, size limits). Failure -> structured `IpcError{code:'INVALID_ARGUMENT'}`; never throw raw errors to the renderer.
6. Run handler; wrap result as `{ok:true,data}|{ok:false,error:{code,message}}`. Internal details logged in main only.
7. Optional rate limit per channel (e.g., `vault:unlock` attempts back off exponentially).

### Preload
```ts
// pseudo
contextBridge.exposeInMainWorld('devbrowser', {
  tabs:  { create: (r) => invoke('tabs:create', r), ... },   // generated from contract per surface
  on:    (event, cb) => subscribe(event, cb)                  // returns unsubscribe; event in allowlist
});
```
- Generated per surface from the contract; no generic `invoke(channel)` exported to the page. The preload holds the channel allowlist as a literal set and checks it again.
- Do not expose `ipcRenderer` or events with `IpcRendererEvent` objects (leaks sender). Strip event, pass payload only.
- Preload built as sandbox-compatible bundle (sandboxed preloads can only `require` a few Electron modules: `contextBridge`, `ipcRenderer`, `webFrame`, etc. **[verify]**); no Node `fs`.

### Streams and long operations
- Request/response for commands. For streams (AI tokens, downloads progress, VPN status, filter-list update progress): renderer calls `x:start` which returns `requestId`; main emits `x:stream {requestId,...}` events to that single webContents; cancel via `x:cancel {requestId}`. Main keeps `AbortController` per request and aborts on cancel, on renderer navigation/destroy, and on timeout.
- Backpressure: coalesce high-rate events (progress, tab loading) at max ~10 Hz in main.

### Content-script channels (tab views)
Three send-only channels: `cs:form-detected` (autofill candidate fields metadata, no values), `cs:page-extract-result` (response to main's request), `cs:dirty-state`. Main validates `senderFrame` origin against the frame's actual URL and tab id; payload size-capped. Content script never receives secrets except on explicit main-initiated fill (see SECURITY.md). **[verify]** whether `webContents.executeJavaScriptInIsolatedWorld` or `WebFrameMain` offers an isolated world from main; if not, use the preload content script path (preferred anyway).

## 6. Module boundaries and dependency rules

```
shared/        (types, zod schemas, constants)   <- imported by all, imports nothing
database/      (connection, migrations, repositories) <- imported only by main services
electron/main/<module>/   service + interface + events, imports shared + database repos + other modules' *interfaces* only
electron/main/ipc/        thin adapters: contract handler -> service call (no business logic)
electron/preload/         generated API + validation
src/                      renderer; imports shared types only; never imports electron/ or database/
```
Enforced with ESLint `no-restricted-imports` / `import/no-restricted-paths` and a Vitest "architecture" test scanning import graphs.

Module communication: service interfaces injected in `app.ts`; async notifications via a typed `EventBus` (e.g., `tab:navigated` consumed by HistoryService, DevShield stats reset; `workspace:switched`; `vault:locked`). No module reaches into another's tables; each repository belongs to one module. DevVPN does not import Browser Core.

## 7. Data flow diagrams

### Address bar to page load
```mermaid
sequenceDiagram
  participant UI as Chrome UI
  participant IPC as IpcRegistry
  participant BC as BrowserCore
  participant TM as TabManager
  participant SH as DevShield
  participant H as HistoryService
  UI->>IPC: tabs:navigate {tabId, input}
  IPC->>IPC: validate sender + zod
  IPC->>BC: navigate(tabId,input)
  BC->>BC: resolveInput (url | search via default engine)
  BC->>BC: policy check (scheme allowlist, no javascript:)
  BC->>TM: loadURL(view)
  TM-->>SH: request via session.webRequest.onBeforeRequest
  SH-->>TM: allow / cancel (+stats)
  TM-->>UI: tab:updated (loading, title, favicon)
  TM-->>H: tab:navigated (non-incognito) -> record visit
```

### Autofill (see SECURITY.md for rules)
```mermaid
sequenceDiagram
  participant P as Page (content script)
  participant M as Main
  participant V as Vault
  P->>M: cs:form-detected {fields meta}
  M->>M: derive frame origin from senderFrame (not from payload)
  M->>V: candidates(origin) [locked -> prompt unlock in chrome UI]
  M-->>UI: show fill suggestion (chrome UI, not page)
  UI->>M: vault:fill {tabId, entryId} (user gesture in chrome UI)
  M->>V: decrypt entry; re-verify origin vs live frame URL
  M->>P: fill {username,password} to isolated-world script
```

### AI request
```mermaid
sequenceDiagram
  participant UI as AI panel
  participant M as Main
  participant C as ConsentService
  participant X as Content extractor
  participant A as Provider adapter
  UI->>M: ai:send {conversationId, prompt, scope: page|selection|none}
  M->>C: consent(provider, scope, origin)? (shows exact payload preview if not granted)
  C-->>M: granted/denied
  M->>X: extract(tabId, scope) -> sanitized text, size-limited
  M->>A: stream(request) with AbortController (key from safeStorage, main only)
  A-->>M: tokens
  M-->>UI: ai:stream {delta}
  M->>M: persist messages (not for incognito unless opted in)
```

### Filter-list update
fetch (main, https only, size and time limits) -> verify content-type/size -> parse in worker (`worker_threads`) into compact index -> validate rule count and error rate (reject list if > X% invalid) -> write to cache file `userData/filters/<id>/<version>.bin` + `filter_lists` row -> atomic swap of active matcher -> keep previous version for rollback. Downloaded content is data only; never `eval`'d.

## 8. Error handling

- Error type `AppError{code, message, cause?, userMessage?}`; codes enumerated in `shared/constants/errors.ts` (`INVALID_ARGUMENT`, `NOT_FOUND`, `FORBIDDEN`, `VAULT_LOCKED`, `PROVIDER_NOT_CONFIGURED`, `PROVIDER_UNAVAILABLE`, `RATE_LIMITED`, `CANCELLED`, `NETWORK`, `TIMEOUT`, `DB`, `INTERNAL`).
- IPC returns `{ok:false,error}`; renderer shows state (loading, error, retry, not-configured). No swallowed errors; no placeholder data on failure.
- Main process: `process.on('uncaughtException'/'unhandledRejection')` log + show non-fatal notice; never exit silently. Logging via file logger with secret redaction (no URLs with tokens, no vault fields, no API keys, no page content); rotated, local only.
- Tab load failures: `did-fail-load` -> internal error page `devbrowser://error?code=&url=` (cert errors, DNS, offline), with retry. Cert errors: default deny; interstitial with explicit per-host, session-scoped, non-persistent override ("proceed anyway") — not available for HSTS hosts.
- DB errors: transactions roll back; migration failure aborts startup with backup restore prompt (see DATABASE.md).

## 9. Crash recovery and session restore

- **Renderer crash**: `render-process-gone` (not deprecated `crashed`) on a tab -> mark tab `crashed`, show "Aw, snap" page with reload; other tabs unaffected. Repeated crash loop (3 in 60 s) stops auto-reload.
- **GPU/utility crash**: `app.on('child-process-gone')` -> log; if GPU repeatedly fails, offer to restart with hardware acceleration disabled (setting; requires restart).
- **App crash / kill**: write session snapshot to `tabs` table (and `workspace_tabs` on explicit save) debounced (2 s after any structural change) and on `before-quit`. A `clean_shutdown` flag in `browser_settings` set to `0` right after startup and `1` in orderly shutdown. If startup sees `0`: show a recovery bar in the window ("DevBrowser did not shut down correctly. Restore tabs?" with Restore and Dismiss; never silently reopen, never restore incognito). In `continue` mode the tabs are restored and the bar says so. As built (Phase 6): the bar replaces the earlier native dialog; `render-process-gone` shows a sad-tab page with the reason (`clean-exit` ignored); `render-process-gone` and `child-process-gone` (GPU included) append to `userData/crash.log` (reason and exit code only, no URLs, capped at 128 KB). Tab discard (Phase 6) is described in section 3.
- Restore previous session setting: `startup = newtab | continue | specific`. `continue` restores last session regardless of crash.
- DB: SQLite WAL mode, `synchronous=NORMAL`; pre-migration file backup; integrity check (`PRAGMA quick_check`) after unclean shutdown; corrupted DB -> rename to `.corrupt-<ts>`, start fresh, tell the user.
- Single instance: `app.requestSingleInstanceLock()`; second launch forwards URL/args to the first instance.

## 10. Other architecture notes

- **Internal pages / protocol**: `protocol.registerSchemesAsPrivileged([{scheme:'devbrowser', privileges:{standard:true, secure:true, supportFetchAPI:true}}])` before `app.ready`; serve with `protocol.handle` (not deprecated `registerFileProtocol` etc.) from packaged assets with path normalization (reject `..`, absolute, encoded traversal), CSP and security headers set in the response. Favicons for UI: `devbrowser://favicon/<hash>` served from a main-side cache so the chrome UI needs no remote `img-src`.
- **Downloads**: `session.on('will-download')`; sanitize filename (strip path separators, reserved Windows names, trailing dots/spaces, length), default folder from `app.getPath('downloads')`, collision suffixing, no auto-open of executables; pause/resume use `DownloadItem.pause/resume` where `canResume()`; persisted in `downloads` and reconciled on restart (in-progress -> `interrupted`, resume via `session.createInterruptedDownload` **[verify]** when URL/etag available).
- **Reader mode / screenshot**: reader: extract with content script, sanitize, render in internal page `devbrowser://reader` (no scripts from source). Screenshot: `webContents.capturePage()` -> PNG buffer -> `dialog.showSaveDialog` -> write in main.
- **Theme**: CSS variables, `nativeTheme.themeSource` for system sync; stored in settings.
- **Build artifacts**: electron-vite (if approved, D2) emits `out/main`, `out/preload`, `out/renderer/<entry>`; electron-builder packs to ASAR with native modules unpacked; Electron fuses flipped at package time (see SECURITY.md).
- **Testing hooks**: a `DEVBROWSER_TEST=1` main-side test API (compiled out of production builds) for E2E to inspect tab/session state.

## 11. Decisions

### Approved decisions

Phase 1A and Phase 1B items; all APPROVED by owner on 2026-12-17 (numbering kept from the original review list).

1. **App menu and tab context menu are native `Menu.popup()` menus**, not HTML. The overlay view (section 2) is not built yet, and an HTML dropdown would render under the page view. Native menus draw above everything and carry the theme / search-engine radio items. The overlay view now exists (Phase 1B, address-bar suggestions) but the menus stay native. **(APPROVED by owner on 2026-12-17)**

2. **Closing the last tab opens a fresh New Tab instead of closing the window/app.** Avoids accidental data loss; Chrome-style "close window" can be added with the session-restore work. **(APPROVED by owner on 2026-12-17)**

3. **Bare domains typed in the address bar get `https://`** (localhost, IPs, `.local` get `http://`). No HTTP fallback yet; that belongs with the Phase 2 HTTPS-upgrade policy. **(APPROVED by owner on 2026-12-17)**

4. **Settings (theme, search engine) persist in `userData/settings.json`** behind a `SettingsStore` interface until the SQLite `SettingsService` exists. Done in Phase 1B: theme is `browser_settings.ui.theme`, the engine is `search_engines.is_default`, with a one-time import of the old file. **(APPROVED by owner on 2026-12-17)**

5. **Chrome UI CSP allows `img-src https: http: data:`** because tab favicons are remote images until the `devbrowser://favicon/` cache protocol is built. Scripts remain `'self'` only; `connect-src 'none'` in production. **(APPROVED by owner on 2026-12-17)**

6. **Only the `fullscreen` permission is granted** (http/https requesters); every other permission, device access and display capture is denied. Needed for HTML5 video fullscreen; the full permission manager is Phase 2. **(APPROVED by owner on 2026-12-17)**

7. **Pinned tabs ask for confirmation when closed via Ctrl+W or the context menu**; the tab's own close button is hidden on pinned tabs. **(APPROVED by owner on 2026-12-17)**

8. **Popup rate limit**: at most 5 page-opened tabs per 3 seconds across the window; excess `window.open` calls are silently denied (no blocked-popup badge yet; Phase 2). **(APPROVED by owner on 2026-12-17)**

9. **Extra shortcuts beyond SPEC section 4**: F5 (reload), F11 (fullscreen), Alt+Left/Right (back/forward). Ctrl+D/H/J (and Ctrl+Shift+O for bookmarks) are registered since Phase 1B; Shift+N stays unregistered until incognito exists. **(APPROVED by owner on 2026-12-17)**

10. **Duplicate tab copies the URL only**, not session history (`navigationHistory.restore` not used yet). **(APPROVED by owner on 2026-12-17)**

11. **Window title bar** uses `titleBarStyle: 'hidden'` + `titleBarOverlay` (native min/max/close). Verified rendering under Xvfb on Linux only; must be checked on Windows 10/11 (DPI, snap layouts). **(APPROVED by owner on 2026-12-17)**

12. **`workspaces` table is created and seeded (five rows, as in DATABASE.md 2.2) in migration 0001**, with no workspace UI, so the foreign keys of `tabs`, `bookmarks`, `history`, `downloads` are real from day one and Phase 3 needs no table rebuild. Everything uses the default workspace `ws-personal`; bookmarks are shared (`workspace_id` NULL). **(APPROVED by owner on 2026-12-17)**

13. **FTS5 is not used.** Bookmark/history search is `LIKE` over indexed columns (escaped wildcards). FTS5 is available in the bundled SQLite and can be added by a later migration if history gets large. **(APPROVED by owner on 2026-12-17)**

14. **Internal pages (`devbrowser://newtab|history|bookmarks|downloads`) are React entries served by the `devbrowser` protocol of the browsing session**, with their own CSP (scripts from self only, no network). Tab views get a preload (`pages.js`) that exposes `window.devbrowserPage` ONLY when the top document is one of those four pages. Main authorises every page IPC call by channel: sender must be a tab's top frame whose URL host is in that channel's host list (`PAGE_CHANNEL_HOSTS`). In `npm run dev` these pages are served from `out/renderer`, so run `npm run build` once first. **(APPROVED by owner on 2026-12-17)**

15. **Address-bar suggestions use a small overlay `WebContentsView`** (sized to the popup, not the window). The text field keeps focus in the chrome view; Up/Down/Enter/Escape go through IPC (`suggest:move/accept/close`), mouse selection through the overlay (`mousedown`). The popup closes 200 ms after the field loses focus. Suggestions are local only (history + bookmarks + the chosen search engine); remote search suggestions remain off (D6). **(APPROVED by owner on 2026-12-17)**

16. **Downloads save straight into `app.getPath('downloads')`** (sanitised name, collision suffix, no Save As prompt). Pause/resume work for live downloads that report `canResume()`; downloads interrupted by a restart become `interrupted` and cannot be resumed (`createInterruptedDownload` not implemented). Open/show-in-folder take only a download id; the stored path must lie inside the downloads folder, and executable/script types need an explicit confirmation to open. Non-persistent (incognito) sessions download but leave no database row. **(APPROVED by owner on 2026-12-17)**

17. **Session restore defaults to `startup.mode = continue`** (restore the previous tabs on every start, also after a crash); the app-menu "On startup" switch selects `newtab`, which asks before restoring after an unclean exit. Only the active restored tab loads at startup, others load when first shown. The snapshot is rewritten 2 s after changes and on window close (single transaction). The recently-closed stack stays in memory only (`tabs.state='closed'` is unused). **(APPROVED by owner on 2026-12-17)**

18. **History records one row per committed main-frame navigation** (including same-document navigations to a different URL; fragment-only changes and failed loads are skipped), http(s) only, with fragments and credentials stripped. Non-persistent partitions are never recorded (explicit guard in `HistoryService`, `SessionService`, `DownloadService`). **(APPROVED by owner on 2026-12-17)**

19. **New Tab content**: speed dial (max 12) and the background reference are stored as JSON values in `browser_settings` (`newtab.speed_dial`, `newtab.background`), not in new tables. Site tiles are colour letter tiles (no remote favicon requests from internal pages). The background is chosen with a native dialog, validated by magic bytes (PNG/JPEG/WebP/GIF, max 12 MB), copied to `userData/newtab/background-<ts>.<ext>` and served only under that generated name. **(APPROVED by owner on 2026-12-17)**

20. **Bookmark import/export** supports DevBrowser JSON and Netscape HTML (Chrome/Firefox/Edge). Import is one transaction, merges same-named folders, skips URLs already present in the target folder, and drops non-http(s) links. Ctrl+D toggles (removes every bookmark of that URL). **(APPROVED by owner on 2026-12-17)**

21. **better-sqlite3 13.2.0 is N-API and has no prebuilt binaries**: `npm install` compiles it from source with node-gyp on every platform (Windows needs Visual Studio Build Tools with the "Desktop development with C++" workload). Because the result is N-API, one compiled binary loads in both plain Node (Vitest) and Electron. `npm install` then runs `scripts/postinstall.mjs` (non-fatal `electron-rebuild`, then a load check); `npm run rebuild` forces an Electron rebuild. **(APPROVED by owner on 2026-12-17)**

22. **`DEVBROWSER_TEST=1` is ignored in packaged builds** (supervisor request): the sandbox is skipped only when `!app.isPackaged`. **(APPROVED by owner on 2026-12-17)**

23. **List sources and licensing.** The seed rows point at the public list URLs (EasyList, EasyPrivacy, uBlock "Badware risks"; the last URL was not verifiable from the container). Lists are downloaded at runtime on the user's machine and not bundled, because EasyList/EasyPrivacy licensing (GPLv3 / CC BY-SA) needs owner review before redistribution. **(APPROVED by owner on 2026-12-18)**

24. **Statistics as aggregates.** `blocked_requests` stores hourly aggregates and `shield_settings` has fewer columns than DATABASE.md 2.11/2.12; `filter_lists` gained `category`, `position` and a `pending` status. **(APPROVED by owner on 2026-12-18)**

25. **GPC and DNT default on.** Sent as headers only; `navigator.globalPrivacyControl` is not exposed. **(APPROVED by owner on 2026-12-18)**

26. **No third-party cookie blocking.** Electron has no reliable switch; the settings page says "not available". Cookie and cache clearing ignore the time range. **(APPROVED by owner on 2026-12-18)**

27. **Engine parsing on the main thread.** No worker yet; revisit if large lists cause jank. **(APPROVED by owner on 2026-12-18)**

28. **Permission rules.** Sub-frame requests are only honoured when same-origin with the top page; pop-ups are allowed within a 3 s user-gesture window (default) or when the site is allowed; `navigator.permissions.query` reports "denied" for ask-style kinds (synchronous check handler). **(APPROVED by owner on 2026-12-18)**

29. **Incognito sharing.** Bookmarks and search suggestions are shared with the normal profile; the history page is empty in incognito; the emptied partition object stays in memory until exit because Electron cannot destroy sessions. **(APPROVED by owner on 2026-12-18)**

30. **Allowlist matching** is by exact hostname, and main-frame navigations are never blocked. **(APPROVED by owner on 2026-12-18)**

31. **Ask-where downloads.** A path chosen in the Save As dialog is trusted only in memory for that run; after a restart, open / show-in-folder refuses paths outside the Downloads folder. **(APPROVED by owner on 2026-12-18)**

32. **Test-only fetch map.** `DEVBROWSER_TEST_LISTS` maps list URLs to local files, honoured only for unpackaged runs with `DEVBROWSER_TEST=1`. **(APPROVED by owner on 2026-12-18)**

33. **Tab state fix.** The tab manager now emits the decorated snapshot, which fixes a latent bug where pushed tab state always had `bookmarked: false`. **(APPROVED by owner on 2026-12-18)**

34. **Workspace switching destroys views.** A switch saves the current tab set, then closes every tab view and lazily restores the target's saved tabs; tabs are not kept alive in the background (memory and isolation first; background media stops on switch). **(APPROVED by owner on 2026-12-18)**

35. **Workspace delete.** Needs an in-page confirmation (main checks a literal `confirmed: true`) and an explicit choice: move its scoped bookmarks and saved tabs to a chosen workspace, or delete them. History rows are re-homed to the fallback workspace. The last workspace cannot be deleted. Deleting the default moves the default flag. **(APPROVED by owner on 2026-12-18)**

36. **Isolation flag change.** Needs a second explicit confirmation when tabs are open (the first call returns the open-tab count); tabs reload in the new partition; cookies and storage are NOT migrated. Deleting an isolated workspace clears its storage via session APIs and may leave an empty partition folder (Windows file locks make deleting it unsafe). **(APPROVED by owner on 2026-12-18)**

37. **What stays global.** History (one list, attributed to a workspace id), downloads, site permissions, DevShield overrides and Clear browsing data (which acts on the default session only). Isolated workspaces therefore share history, permissions and shield settings with the others. Stated in the settings page. **(APPROVED by owner on 2026-12-18)**

38. **Bookmark scope.** Each bookmark is visible in all workspaces or one; folders are always global. New bookmarks default to "this workspace"; existing bookmarks stayed global. **(APPROVED by owner on 2026-12-18)**

39. **Workspace shortcut.** Ctrl+Shift+1..9 switches to the Nth workspace (physical digit key); a per-workspace search engine overrides the global one; at most 24 workspaces. **(APPROVED by owner on 2026-12-18)**

40. **Vault record format.** One AES-256-GCM payload per entry (origin, title, username, password, notes) with AAD binding id and format; origin lookup by HMAC under an HKDF index key; the DEK is wrapped by the scrypt key and by the recovery key, and the password-wrapped copy is additionally encrypted with `safeStorage` when real OS protection exists (Linux `basic_text` counts as none). This replaces the DeviceSecret sketch in SECURITY.md section 4; the UI states which protection is active. **(APPROVED by owner on 2026-12-18)**

41. **Unlock throttling and header validation.** 5 free attempts, then 2^(n-5) s up to 300 s, persisted in the header; header KDF parameters must be a power of two N at or above 2^16 so a tampered header cannot weaken the KDF. **(APPROVED by owner on 2026-12-18)**

42. **Own strength estimator, no zxcvbn.** Advisory score 0-4; master password must be 12+ characters and score at least 2. **(APPROVED by owner on 2026-12-18)**

43. **Vault timings.** Auto-lock default 5 min (1/5/15/30/60/never), clipboard clear after 30 s only if unchanged (SECURITY.md sketch said 20 s), revealed password hides after 10 s, 30-day encrypted-backup reminder instead of automatic backup files. **(APPROVED by owner on 2026-12-18)**

44. **Capture and fill scope.** Top frame, http(s) only, trusted `submit` events only (no password-change or multi-step flows); fill only after the user picks an account in the toolbar key menu; exact origin, https or loopback http; a form or `formaction` pointing to another registrable domain blocks the fill with a warning. The registrable-domain check uses a small built-in suffix list, not the full Public Suffix List. **(APPROVED by owner on 2026-12-18)**

45. **Incognito and the vault.** No save prompts in private windows; fill only when the vault is unlocked and the user picks the account. **(APPROVED by owner on 2026-12-18)**

46. **Vault page and key button.** `devbrowser://vault` is an internal page whose IPC is bound to that host only; the toolbar key button opens a native menu (like the workspace switcher) so it can sit above the page view; the save-login prompt is an overlay panel. **(APPROVED by owner on 2026-12-18)**

47. **Import behaviour.** CSV rows with non-https origins (except loopback) or empty passwords are skipped and reported; entries identical in origin, username and password are not duplicated; plaintext CSV export needs master-password re-entry; `.dvvault` files use their own passphrase and KDF header. **(APPROVED by owner on 2026-12-18)**

48. **Test-only control server.** `DEVBROWSER_TEST_CONTROL_PORT` starts an HTTP listener on 127.0.0.1 exposing tab state, the fill action and the pending save prompt, only for unpackaged runs with `DEVBROWSER_TEST=1`; it cannot return secrets. Used by the Xvfb smoke test because native menus and panels cannot be driven via CDP. **(APPROVED by owner on 2026-12-18)**

49. **safeStorage async API.** The vault uses `isAsyncEncryptionAvailable` / `encryptStringAsync` / `decryptStringAsync` (the sync ones are deprecated in Electron 45); availability is probed once at startup and cached. **(APPROVED by owner on 2026-12-18)**

50. **Internal page list.** `vault` was added to the internal page hosts the user may open (web pages still cannot navigate to any `devbrowser:` URL). **(APPROVED by owner on 2026-12-18)**

51. **Sidebar placement.** DevAI is a right-docked view, 380 px wide (300 px in narrow windows); the page view shrinks. Ctrl+Shift+Y, a toolbar button and an app-menu entry open it. **(APPROVED by owner on 2026-12-18)**

52. **Settings storage.** AI and translation preferences are `browser_settings` keys (`ai.*`, `translate.*`). The `translation_settings` table sketched in DATABASE.md was not created; provider data lives in `ai_providers` and a new `translation_providers` table. **(APPROVED by owner on 2026-12-18)**

53. **Keys need the OS key store.** Without safeStorage/DPAPI the app refuses to save a key (no master-password-only fallback and no plaintext). **(APPROVED by owner on 2026-12-18)**

54. **Consent scope.** Per origin and provider, one list shared by AI and translation. Private windows always ask and never store. Plain chat without page content needs no consent. **(APPROVED by owner on 2026-12-18)**

55. **Local language detection.** The translate offer uses a local heuristic (script plus common words, 8 languages) so an offer sends no data. The page `lang` attribute is used when present. **(APPROVED by owner on 2026-12-18)**

56. **OpenAI and Gemini over fetch.** They use their REST endpoints instead of the official SDKs (smaller, one shared stream parser). Anthropic uses the official `@anthropic-ai/sdk` 1.22.0, pinned exact. The REST adapters are NOT VERIFIED against the live APIs. **(APPROVED by owner on 2026-12-18)**

57. **Anthropic defaults.** Model `claude-opus-5-5`, with `claude-sonnet-5-5` and `claude-haiku-5-5` as offline defaults, adaptive thinking, `effort` medium, max_tokens 16000. Effort is only sent to models that support it. OpenAI and Gemini show models only from their list endpoint, and none when no key is saved. **(APPROVED by owner on 2026-12-18)**

58. **No model tools in v1.** The model cannot act in the browser. Any future agent mode needs a new security review (SECURITY.md section 5). **(APPROVED by owner on 2026-12-18)**

59. **LibreTranslate URL.** The one user-supplied URL: https only, no credentials, query or fragment. Private and LAN hosts are allowed because self-hosting is the purpose. **(APPROVED by owner on 2026-12-18)**

60. **Translation history and popups.** History stores a hash and a length; excerpts are off by default (`translate.store_excerpts`). Selection translation uses a small panel popup; the page-translation bar sits in the chrome header. **(APPROVED by owner on 2026-12-18)**

61. **Selection context menu.** Selected text gets two native menu items: Translate selection and Ask DevAI about selection. No page script is involved. **(APPROVED by owner on 2026-12-18)**

62. **Test-only AI override.** `DEVBROWSER_TEST_AI` (local mock base URLs and an in-memory key protector) is gated like `DEVBROWSER_TEST_LISTS`. `jsdom` 31.3.0 and `@types/jsdom` are dev dependencies for DOM fixture tests and are not shipped. **(APPROVED by owner on 2026-12-18)**

63. **Size caps.** 30,000 characters of page text for AI; 120,000 characters and 4,000 text nodes for page translation; batches of up to 100 strings or 4,500 characters (40 and 3,000 for AI translation). **(APPROVED by owner on 2026-12-18)**

64. **Process model for VPN.** Windows VPN profiles are driven with the built-in VpnClient PowerShell cmdlets (Windows PowerShell 5.1, absolute path) and `rasdial.exe`, started only through an injectable `ProcessRunner` with argument arrays. No new dependency and no native module. PowerShell receives one fixed script and its parameters as JSON on stdin. **(APPROVED by owner on 2026-12-18)**

65. **rasdial credentials on argv.** `rasdial` only takes the user name and password as arguments, so they are visible to same-user processes for the seconds a connection attempt runs. Accepted for v1 and documented (SECURITY.md section 7); a `RasDial` P/Invoke through PowerShell `Add-Type` would avoid it but could not be tested here. **(APPROVED by owner on 2026-12-18)**

66. **Profile naming and ownership.** Windows profiles are named `DevBrowser - <12 lowercase hex>` (generated, never user text); the user-visible label lives in the database. DevBrowser only creates, reads and removes names matching that pattern; leftovers without a database row are shown as orphans. **(APPROVED by owner on 2026-12-18)**

67. **First-time confirmation.** The first Windows profile creation shows a native confirmation dialog (the page cannot answer it); the consent is remembered in `vpn.system_confirmed`. **(APPROVED by owner on 2026-12-18)**

68. **Verification definition.** "Connected (verified)" = `rasdial` success + `Get-VpnConnection` reports Connected + public IP differs from the baseline measured before connecting, through a configurable HTTPS echo endpoint (default `https://api.ipify.org?format=json`), fetched with Electron `net` after `closeAllConnections()`. It can be disabled; the result is then labelled as not verified. **(APPROVED by owner on 2026-12-18)**

69. **VPN Gate use.** Official CSV list over HTTPS only (no HTTP fallback), treated as untrusted; L2TP/IPsec with the project's public credentials and key, SSTP through `<hostname>.opengw.net`. Protocol availability per server is not in the list, so it is shown as "advertised", never as guaranteed. **(APPROVED by owner on 2026-12-18)**

70. **Bounded reconnect.** At most 3 automatic reconnect attempts after a drop (waits 3 s, 10 s, 30 s), none for credential/profile errors, then an error state with a Reconnect button. Status polling every 5 s with doubling backoff up to 60 s on failed polls. **(APPROVED by owner on 2026-12-18)**

71. **VPN outlives the app.** DevBrowser does not disconnect the VPN when it closes (it is a system-wide Windows connection); on the next start a connected DevBrowser profile is adopted and shown as connected but not verified. **(APPROVED by owner on 2026-12-18)**

72. **VPN UI placement.** Toolbar button and panel through the existing `PanelOverlay` (a `vpn` panel kind); management in `devbrowser://settings/vpn` (host `settings`). The VPN service is app-wide (`services.vpn`), independent of any window and of the browser core. **(APPROVED by owner on 2026-12-18)**

73. **Encryption level and auth defaults (to verify on Windows).** Profiles are created with `-EncryptionLevel Required`; L2TP and SSTP use `-AuthenticationMethod MSChapv2` (custom servers may choose CHAP or PAP); IKEv2 uses `-AuthenticationMethod Eap` with Windows' default EAP configuration (Windows rejects MSCHAPv2/CHAP/PAP for IKEv2, confirmed on a real Windows CI runner), no hand-written EAP XML. Whether `rasdial` can supply the user name and password to an EAP IKEv2 profile is unverified [verify on Windows]; if not, such profiles must be connected from Windows Settings, full tunnel (no split tunnelling), `-RememberCredential` never set. IKEv2 supports user name and password only; certificate IKEv2 is left to Windows settings. **(APPROVED by owner on 2026-12-18)**

74. **Test-only Windows integration.** `tests/integration/vpn-windows.test.ts` runs only with `DEVBROWSER_WIN_INTEGRATION=1` on Windows (set for the `windows-latest` CI job); it creates, reads back and removes profiles and never connects. **(APPROVED by owner on 2026-12-18)**

### Decisions pending owner review

Made where the approved docs were silent; each is the most conservative option and easy to reverse. Phases 2 and 3 (items 23-50) were approved on 2026-12-18 (above). Phase 4 items are numbered from 51.

Phase 5 items (64-74) were approved on 2026-12-18 (above). Phase 6 items are numbered from 75.

75. **App id `com.devbrowser.app`** (installer, shortcuts, Windows notifications grouping). Changing it later breaks in-place upgrade.
76. **`"license": "UNLICENSED"`** in package.json (no licence has been chosen; the repository stays all-rights-reserved until you decide).
77. **Update checks default on** (`updates.auto_check`): 60 s after start and every 6 h, only fetching `latest.yml`; download and install always need the user's click. Updates are off in development and unsigned builds verify by sha512 only (SECURITY.md section 10).
78. **Tab discard defaults**: on, after 30 minutes inactive, never the active, pinned, audible, loading or form-dirty tab. Discarded tabs keep their back/forward list but lose scroll and page JS state.
79. **Recovery bar replaces the native "restore tabs?" dialog** after an unclean exit in newtab mode; incognito is never restored.
80. **`devbrowser://settings/vpn` route** was missing from the protocol handler allowlist (bug fix), plus new `/about` and `/performance` routes; asset paths with encoded slashes are now rejected.
81. **Test-only hooks**: about:blank placeholders for restored background tabs, `/shortcut` and `/discard` control routes, all gated by `DEVBROWSER_TEST=1` and not packaged. Reason: Playwright hangs on launch when 3 or more never-loaded tab targets exist.
82. **`DEVBROWSER_SMOKE_QUIT=1`** is honoured only in packaged builds; it writes `smoke-ok.json` and quits (used by CI install smoke).
83. **Dependency overrides**: only `semver` 7.8.6 (electron-updater). The `tar` 8 override was removed because node-gyp 12 needs tar 7 (`npm ci` broke); the dev-only tar advisory stays open (SECURITY-REVIEW.md). Also moving `electron`, `react`, `react-dom`, `lucide-react`, `zustand` to devDependencies.
84. **Uninstaller prompts**: keep user data by default; separate question to remove only `DevBrowser - <id>` VPN profiles via a fixed script; silent uninstall and updates keep everything.
85. **Installer languages**: only en-US Chromium locale packs are shipped (smaller installer); per-user install by default, folder choice allowed.
86. **Filter-list parsing stays on the main thread**; moving to a worker_thread was judged not low-risk (docs/PERFORMANCE.md).
87. **Signed-build configs** (`electron-builder.signed-*.yml`) are prepared but untested; they need the owner's certificate or Azure account.
