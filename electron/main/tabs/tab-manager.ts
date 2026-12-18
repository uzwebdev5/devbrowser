import { app, WebContentsView, type WebContents, type Session } from 'electron';
import type { ClosedTabRecord } from './tab-state';
import { TabState } from './tab-state';
import type { FindResult, TabDto, TabsSnapshot } from '../../../shared/browser/types';
import { matchShortcut, type ShortcutCommand } from '../../../shared/browser/shortcuts';
import { DEFAULT_ZOOM, zoomIn, zoomOut } from '../../../shared/browser/zoom';
import type { SearchEngine } from '../../../shared/address-bar/search-engines';
import type { HistoryTransition, SavedTab } from '../../../shared/data/types';
import { resolveInput } from '../../../shared/address-bar/resolve-input';
import {
  NEW_TAB_URL,
  isAllowedPageNavigation,
  isAllowedUserNavigation,
  securityKindForUrl,
} from '../../../shared/address-bar/url-policy';
import { IpcHandlerError } from '../ipc/registry';
import { registerRole } from '../security/guards';
import { errorPageUrl } from '../security/internal-pages';
import { sadTabMessage } from '../../../shared/browser/sad-tab';
import { DIRTY_INPUT_PROBE, discardVerdict } from '../../../shared/browser/discard';

/** What the TabManager needs from the window that hosts the page views. */
export interface TabHost {
  attachContentView(view: WebContentsView): void;
  detachContentView(view: WebContentsView): void;
  /** True once the hosting window is destroyed: the host's views are gone, so nothing may be detached from it. */
  isWindowDestroyed(): boolean;
  focusChrome(): void;
  setHtmlFullscreen(on: boolean): void;
  onShortcut(command: ShortcutCommand): void;
  emitTabs(snapshot: TabsSnapshot): void;
  emitFind(result: FindResult): void;
  getSearchEngine(): SearchEngine;
  confirmClosePinned(): Promise<boolean>;
  /** True if the (http/https) URL is bookmarked; drives the toolbar star. */
  isBookmarked(url: string): boolean;
  /** Records a history visit; returns the visit id (null if the guard or URL policy skipped it). */
  recordVisit(partition: string, url: string, transition: HistoryTransition): string | null;
  updateVisitTitle(visitId: string, title: string): void;
  /** DevShield counters and status for a tab's page. */
  shieldInfo(wcId: number, url: string): { blocked: number; on: boolean };
  /** Reload / explicit reset of the tab's blocked counters. */
  resetShield(wcId: number): void;
  /** Pop-up decision for a window.open from the tab (user-gesture rule + per-site setting). */
  popupDecision(tabId: string, openerUrl: string): 'allow' | 'block';
  /** The user clicked or typed in a tab (transient user activation for the pop-up gate). */
  userGesture(tabId: string): void;
  /** The user clicked into page content: transient popups (shield panel) close. */
  pageInteraction(): void;
  /** A tab's page is gone or committed a new document: pending permission prompts of `wcId` are denied. */
  pageGone(wcId: number, destroyed: boolean): void;
  /** DevTranslate / DevAI hooks (optional): a new main-frame document started, a page finished loading, a tab was closed. */
  pageNavigating?(tabId: string): void;
  pageLoaded?(tabId: string): void;
  tabDestroyed?(tabId: string): void;
  /** Inactive-tab discard settings (read on every sweep, so the settings page takes effect at once). */
  discardPolicy?(): { enabled: boolean; idleMs: number };
  /** Right-click inside page content with a text selection (returns nothing; the host may show a native menu). */
  pageSelectionMenu?(tabId: string, selectionText: string): void;
}

interface Runtime {
  view: WebContentsView;
  /** Real URL to retry when the tab shows the internal error page. */
  failedUrl: string | null;
  /** Restored tab that has not been loaded yet: loads on first activation (no 30 page loads at startup). */
  pendingUrl: string | null;
  /** Zoom to apply once the restored page has loaded. */
  restoreZoom: number | null;
  /** How the next committed navigation was started (typed/search/reload); consumed by did-navigate. */
  pendingTransition: HistoryTransition | null;
  lastVisitId: string | null;
  lastVisitUrl: string | null;
  /** URLs that turned into downloads: their aborted navigation must not show an error page. */
  downloadUrls: Set<string>;
  /** Back/forward list kept when the page is discarded; restored on activation. */
  discardedHistory: { entries: Electron.NavigationEntry[]; index: number } | null;
  discarded: boolean;
}

const POPUP_WINDOW_MS = 3000;
const POPUP_MAX_PER_WINDOW = 5;

export class TabManager {
  private readonly state = new TabState();
  private readonly runtimes = new Map<string, Runtime>();
  private attachedId: string | null = null;
  private emitScheduled = false;
  private readonly popupTimes: number[] = [];

  private readonly hookedSessions = new WeakSet<Session>();

  constructor(
    /** Session new tabs are created in. Replaced by `replaceAll` when the active workspace changes. */
    private session: Session,
    private readonly host: TabHost,
    /** Electron partition of `session`; non-persistent partitions are incognito (no history). */
    private partition: string,
    /** Preload for tab views; exposes the page API only on our own internal pages. */
    private readonly pagePreloadPath: string,
  ) {
    this.hookSession(session);
  }

  /**
   * A navigation that becomes a download (or whose download is cancelled) fails with a network-ish error code;
   * remember the URL so did-fail-load can ignore it. Once per session (workspaces may use several).
   */
  private hookSession(session: Session): void {
    if (this.hookedSessions.has(session)) return;
    this.hookedSessions.add(session);
    session.on('will-download', (_e, item, wc) => {
      const id = wc ? this.tabIdForWebContents(wc) : null;
      if (id) this.runtimes.get(id)?.downloadUrls.add(item.getURL());
    });
  }

  /** Partition new tabs currently use (workspace switching, tests). */
  get currentPartition(): string {
    return this.partition;
  }

  /**
   * Workspace switch: closes EVERY tab (their views are destroyed; no reopen record), points new tabs at
   * `ctx` and restores `plan` lazily (only the active tab loads now). With an empty plan one New Tab opens.
   */
  replaceAll(ctx: { session: Session; partition: string }, plan: { tabs: readonly SavedTab[]; activeIndex: number }): void {
    for (const id of this.state.ids()) {
      this.state.close(id, { remember: false });
      this.destroyView(id);
    }
    this.state.clearClosed();
    this.session = ctx.session;
    this.partition = ctx.partition;
    this.hookSession(ctx.session);
    if (!this.restore(plan.tabs, plan.activeIndex)) this.create({ activate: true });
  }

  /** All tabs' saved form (workspace save, session snapshot). */
  tabCount(): number {
    return this.state.size;
  }

  // ---------- queries ----------
  snapshot(): TabsSnapshot {
    const snap = this.state.snapshot();
    return {
      ...snap,
      tabs: snap.tabs.map((t) => {
        const wc = this.runtimes.get(t.id)?.view.webContents;
        const shield = wc && !wc.isDestroyed() ? this.host.shieldInfo(wc.id, t.url) : { blocked: 0, on: true };
        return { ...t, bookmarked: this.host.isBookmarked(t.url), blocked: shield.blocked, shieldOn: shield.on };
      }),
    };
  }

  /** The tab's webContents (null if gone). Used by DevVault to reach the top frame. */
  webContentsFor(id: string): WebContents | null {
    const wc = this.runtimes.get(id)?.view.webContents;
    return wc && !wc.isDestroyed() ? wc : null;
  }

  /** webContents id of a tab's view (DevShield and permission prompts are keyed by it). */
  webContentsIdOf(id: string): number | null {
    const wc = this.runtimes.get(id)?.view.webContents;
    return wc && !wc.isDestroyed() ? wc.id : null;
  }

  /** Records a blocked pop-up on the tab (shown in the shield popup). */
  notePopupBlocked(id: string): void {
    const cur = this.state.get(id);
    if (!cur) return;
    this.state.update(id, { popupsBlocked: cur.popupsBlocked + 1 });
    this.scheduleEmit();
  }

  /** Re-emits the tab list (e.g. bookmark star changed). */
  refresh(): void {
    this.scheduleEmit();
  }

  tabIdForWebContents(wc: WebContents): string | null {
    for (const [id, rt] of this.runtimes) if (rt.view.webContents === wc) return id;
    return null;
  }

  tabIdForWebContentsId(wcId: number): string | null {
    for (const [id, rt] of this.runtimes) if (!rt.view.webContents.isDestroyed() && rt.view.webContents.id === wcId) return id;
    return null;
  }

  /** Sends an event to every tab currently showing devbrowser://<host>. */
  sendToInternalPages(hosts: readonly string[], channel: string, payload: unknown): void {
    for (const rt of this.runtimes.values()) {
      const wc = rt.view.webContents;
      if (wc.isDestroyed()) continue;
      try {
        const u = new URL(wc.getURL());
        if (u.protocol === 'devbrowser:' && hosts.includes(u.hostname)) wc.send(channel, payload);
      } catch {
        /* not an internal page */
      }
    }
  }

  activeTabId(): string | null {
    return this.state.active;
  }

  getTab(id: string): TabDto | undefined {
    return this.state.get(id);
  }

  private wc(id: string): WebContents {
    const rt = this.runtimes.get(id);
    if (!rt) throw new IpcHandlerError('NOT_FOUND', 'Tab not found');
    return rt.view.webContents;
  }

  // ---------- lifecycle ----------
  /** A fresh, unloaded tab view. An unloaded view costs no renderer process (measured: docs/PERFORMANCE.md). */
  private newView(): WebContentsView {
    const view = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        session: this.session,
        // Untrusted content. The preload exposes nothing unless the document is one of our internal pages.
        preload: this.pagePreloadPath,
        spellcheck: true,
      },
    });
    registerRole(view.webContents, 'tab');
    return view;
  }

  create(
    opts: {
      url?: string;
      activate?: boolean;
      openerTabId?: string | null;
      afterTabId?: string | null;
      pinned?: boolean;
      /** Restore: show saved title/favicon and load the page only when the tab is first shown. */
      deferred?: { title: string | null; faviconUrl: string | null; zoom: number };
    } = {},
  ): TabDto {
    const url = opts.url ?? NEW_TAB_URL;
    if (!isAllowedUserNavigation(url)) throw new IpcHandlerError('INVALID_ARGUMENT', 'URL not allowed');
    const id = this.state.create({ ...opts, url });
    const view = this.newView();
    this.runtimes.set(id, {
      view,
      failedUrl: null,
      pendingUrl: opts.deferred ? url : null,
      restoreZoom: opts.deferred && opts.deferred.zoom !== 1 ? opts.deferred.zoom : null,
      pendingTransition: null,
      lastVisitId: null,
      lastVisitUrl: null,
      downloadUrls: new Set(),
      discardedHistory: null,
      discarded: false,
    });
    this.wire(id, view.webContents);
    if (opts.deferred) {
      this.state.update(id, { title: opts.deferred.title ?? '', faviconUrl: opts.deferred.faviconUrl, zoom: opts.deferred.zoom });
      // TEST ONLY (unpackaged DEVBROWSER_TEST=1): Playwright's Electron launch stalls when several never-loaded page
      // targets exist at start-up, so give each a blank document. Real restores keep views unloaded (no process).
      if (!app.isPackaged && process.env['DEVBROWSER_TEST'] === '1' && !opts.activate) void view.webContents.loadURL('about:blank').catch(() => undefined);
    } else {
      void view.webContents.loadURL(url).catch(() => {
        /* failures are surfaced through did-fail-load */
      });
    }
    if (this.state.active === id) this.showActive();
    this.scheduleEmit();
    const dto = this.state.get(id);
    if (!dto) throw new IpcHandlerError('INTERNAL', 'Tab creation failed');
    return dto;
  }

  /** Close used by the UI close button. Pinned tabs close without confirmation here; shortcut path asks first. */
  close(id: string): void {
    const result = this.state.close(id);
    if (!result) throw new IpcHandlerError('NOT_FOUND', 'Tab not found');
    this.destroyView(id);
    if (this.state.size === 0) {
      this.create({ activate: true });
      return;
    }
    if (result.nextActiveId) this.showActive();
    this.scheduleEmit();
  }

  async requestClose(id: string): Promise<void> {
    const tab = this.state.get(id);
    if (!tab) return;
    if (tab.pinned && !(await this.host.confirmClosePinned())) return;
    if (this.state.has(id)) this.close(id);
  }

  private destroyView(id: string): void {
    const rt = this.runtimes.get(id);
    if (!rt) return;
    this.runtimes.delete(id);
    if (this.attachedId === id) {
      // After the window is destroyed (Windows 'closed' event) its contentView no longer exists.
      if (!this.host.isWindowDestroyed()) this.host.detachContentView(rt.view);
      this.attachedId = null;
    }
    const wc = rt.view.webContents;
    this.host.tabDestroyed?.(id);
    if (!wc.isDestroyed()) {
      this.host.pageGone(wc.id, true);
      wc.removeAllListeners();
      wc.close();
    }
  }

  activate(id: string): void {
    if (!this.state.activate(id)) throw new IpcHandlerError('NOT_FOUND', 'Tab not found');
    this.showActive();
    this.scheduleEmit();
  }

  cycle(delta: 1 | -1): void {
    const next = this.state.neighbourOfActive(delta);
    if (next) this.activate(next);
  }

  duplicate(id: string): TabDto {
    const tab = this.state.get(id);
    const rt = this.runtimes.get(id);
    if (!tab || !rt) throw new IpcHandlerError('NOT_FOUND', 'Tab not found');
    // Session history is not cloned in Part A; the duplicate opens the same URL.
    return this.create({ url: rt.failedUrl ?? tab.url, afterTabId: id, activate: true });
  }

  setPinned(id: string, pinned: boolean): void {
    if (!this.state.has(id)) throw new IpcHandlerError('NOT_FOUND', 'Tab not found');
    this.state.setPinned(id, pinned);
    this.scheduleEmit();
  }

  move(id: string, toIndex: number): void {
    if (!this.state.has(id)) throw new IpcHandlerError('NOT_FOUND', 'Tab not found');
    this.state.move(id, toIndex);
    this.scheduleEmit();
  }

  reopenClosed(): TabDto | null {
    const rec: ClosedTabRecord | undefined = this.state.popClosed();
    if (!rec) return null;
    const dto = this.create({ url: rec.url, activate: true, pinned: rec.pinned });
    // Put it back where it was (pinned/unpinned block rules still apply).
    this.state.move(dto.id, rec.index);
    this.scheduleEmit();
    return this.state.get(dto.id) ?? dto;
  }

  /**
   * Session restore: recreates saved tabs in order. Only the active tab loads now; the others load when first
   * shown. Returns false if there was nothing to restore.
   */
  restore(tabs: readonly SavedTab[], activeIndex: number): boolean {
    if (tabs.length === 0) return false;
    tabs.forEach((t, i) => {
      this.create({
        url: t.url,
        activate: i === activeIndex,
        pinned: t.pinned,
        deferred: { title: t.title, faviconUrl: t.faviconUrl, zoom: t.zoom },
      });
    });
    return true;
  }

  /** Opens devbrowser://<page> in a tab: focuses an existing one, otherwise creates it. */
  openInternal(page: 'newtab' | 'history' | 'bookmarks' | 'downloads' | 'settings' | 'vault', path = ''): void {
    const url = `devbrowser://${page}${path}`;
    if (page !== 'newtab') {
      const existing = this.state.snapshot().tabs.find((t) => t.url === url || t.url === `${url}/` || (page === 'settings' && t.url.startsWith('devbrowser://settings')));
      if (existing && page === 'settings' && existing.url !== url) {
        this.navigate(existing.id, url);
        this.activate(existing.id);
        return;
      }
      if (existing) {
        this.activate(existing.id);
        return;
      }
    }
    this.create({ url, activate: true });
  }

  destroyAll(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
    for (const id of [...this.runtimes.keys()]) this.destroyView(id);
  }

  // ---------- view attachment ----------
  private showActive(): void {
    const id = this.state.active;
    if (this.attachedId && this.attachedId !== id) {
      const prev = this.runtimes.get(this.attachedId);
      if (prev) {
        prev.view.webContents.stopFindInPage('clearSelection');
        this.host.detachContentView(prev.view);
      }
      this.attachedId = null;
    }
    if (!id) return;
    const rt = this.runtimes.get(id);
    if (!rt) return;
    this.host.attachContentView(rt.view);
    this.attachedId = id;
    if (rt.pendingUrl) {
      const url = rt.pendingUrl;
      rt.pendingUrl = null;
      const wc = rt.view.webContents;
      const hist = rt.discardedHistory;
      rt.discardedHistory = null;
      if (rt.discarded) {
        rt.discarded = false;
        this.state.update(id, { discarded: false });
      }
      // A discarded tab gets its back/forward list back; a restored (never shown) one just loads.
      const reload = (): void => void wc.loadURL(url).catch(() => {});
      if (hist && hist.entries.length > 0) {
        wc.navigationHistory.restore({ entries: hist.entries, index: hist.index }).catch(reload);
      } else {
        reload();
      }
    }
    rt.view.webContents.focus();
  }

  // ---------- inactive-tab discard ----------
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private sweeping = false;

  /** Starts the periodic sweep (every minute). Safe to call once; cleared by `destroyAll`. */
  startDiscardSweeps(intervalMs = 60_000): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => void this.sweepInactive().catch(() => undefined), intervalMs);
    this.sweepTimer.unref?.();
  }

  /** Discards every background tab the policy allows. Returns how many were discarded. */
  async sweepInactive(now = Date.now(), idleOverrideMs?: number): Promise<number> {
    const policy = this.host.discardPolicy?.();
    if (!policy?.enabled || this.sweeping) return 0;
    this.sweeping = true;
    let n = 0;
    try {
      for (const id of this.state.ids()) {
        if (await this.discardIfIdle(id, now, idleOverrideMs ?? policy.idleMs)) n++;
      }
    } finally {
      this.sweeping = false;
    }
    return n;
  }

  /**
   * Frees the page of one background tab: destroys its view (the renderer process ends) and puts a fresh, unloaded view
   * in its place. Title, icon, address, zoom and the back/forward list are kept; the page reloads when the tab is
   * activated. Returns false (and changes nothing) when the policy says no or the unsaved-input probe is not clean.
   */
  async discardIfIdle(id: string, now: number, idleMs: number): Promise<boolean> {
    const rt = this.runtimes.get(id);
    const tab = this.state.get(id);
    if (!rt || !tab) return false;
    const wc = rt.view.webContents;
    if (wc.isDestroyed()) return false;
    const facts = (dirty: boolean | 'unknown') => ({
      active: this.state.active === id,
      pinned: tab.pinned,
      audible: wc.isCurrentlyAudible(),
      loading: tab.loading || wc.isLoading(),
      url: tab.url,
      lastActiveAt: this.state.lastActiveAtOf(id) ?? now,
      hasLivePage: !rt.pendingUrl && !rt.discarded,
      showingError: rt.failedUrl !== null || tab.security === 'error',
      dirtyInput: dirty,
    });
    // Cheap checks first; only then ask the page about unsaved input.
    const pre = discardVerdict(facts(false), now, idleMs);
    if (!pre.discard) return false;
    let dirty: boolean | 'unknown' = 'unknown';
    try {
      dirty = await Promise.race([
        wc.executeJavaScript(DIRTY_INPUT_PROBE, false) as Promise<boolean>,
        new Promise<'unknown'>((r) => setTimeout(() => r('unknown'), 1500)),
      ]);
    } catch {
      dirty = 'unknown';
    }
    // The tab may have been activated, navigated or closed while the probe ran.
    const rt2 = this.runtimes.get(id);
    const tab2 = this.state.get(id);
    if (!rt2 || rt2 !== rt || !tab2 || wc.isDestroyed()) return false;
    const verdict = discardVerdict({ ...facts(dirty), url: tab2.url, loading: tab2.loading || wc.isLoading(), showingError: rt.failedUrl !== null || tab2.security === 'error', pinned: tab2.pinned }, now, idleMs);
    if (!verdict.discard) return false;

    let hist: Runtime['discardedHistory'] = null;
    try {
      hist = { entries: wc.navigationHistory.getAllEntries(), index: wc.navigationHistory.getActiveIndex() };
    } catch {
      hist = null;
    }
    this.host.pageGone(wc.id, true);
    wc.removeAllListeners();
    wc.close();
    rt.view = this.newView();
    this.wire(id, rt.view.webContents);
    rt.pendingUrl = tab2.url;
    rt.discarded = true;
    rt.discardedHistory = hist;
    rt.restoreZoom = tab2.zoom !== 1 ? tab2.zoom : null;
    this.state.update(id, { discarded: true, loading: false, blocked: 0 });
    this.host.pageNavigating?.(id);
    this.scheduleEmit();
    return true;
  }

  /** Called by the window layout code so the active view is always sized correctly. */
  activeView(): WebContentsView | null {
    return this.attachedId ? (this.runtimes.get(this.attachedId)?.view ?? null) : null;
  }

  // ---------- navigation ----------
  navigate(id: string, input: string, transition?: HistoryTransition): void {
    const wc = this.wc(id);
    const resolved = resolveInput(input, this.host.getSearchEngine());
    if (resolved.kind === 'invalid') {
      throw new IpcHandlerError('INVALID_ARGUMENT', `Cannot navigate: ${resolved.reason}`);
    }
    if (!isAllowedUserNavigation(resolved.url)) throw new IpcHandlerError('INVALID_ARGUMENT', 'URL not allowed');
    const rt = this.runtimes.get(id);
    if (rt) {
      rt.failedUrl = null;
      rt.pendingUrl = null;
      rt.pendingTransition = transition ?? (resolved.kind === 'search' ? 'search' : 'typed');
    }
    this.state.update(id, { url: resolved.url, security: securityKindForUrl(resolved.url) });
    this.scheduleEmit();
    void wc.loadURL(resolved.url).catch(() => {});
  }

  back(id: string): void {
    const h = this.wc(id).navigationHistory;
    if (h.canGoBack()) h.goBack();
  }

  forward(id: string): void {
    const h = this.wc(id).navigationHistory;
    if (h.canGoForward()) h.goForward();
  }

  reload(id: string): void {
    const wc = this.wc(id);
    this.host.resetShield(wc.id);
    const rt = this.runtimes.get(id);
    if (rt) {
      if (rt.pendingUrl) {
        const url = rt.pendingUrl;
        rt.pendingUrl = null;
        void wc.loadURL(url).catch(() => {});
        return;
      }
      rt.pendingTransition = 'reload';
    }
    const failed = rt?.failedUrl;
    if (failed) {
      void wc.loadURL(failed).catch(() => {});
      return;
    }
    wc.reload();
  }

  stop(id: string): void {
    this.wc(id).stop();
  }

  // ---------- zoom ----------
  private setZoom(id: string, factor: number): void {
    const wc = this.wc(id);
    wc.setZoomFactor(factor);
    this.state.update(id, { zoom: wc.getZoomFactor() });
    this.scheduleEmit();
  }

  zoomIn(id: string): void {
    this.setZoom(id, zoomIn(this.wc(id).getZoomFactor()));
  }

  zoomOut(id: string): void {
    this.setZoom(id, zoomOut(this.wc(id).getZoomFactor()));
  }

  zoomReset(id: string): void {
    this.setZoom(id, DEFAULT_ZOOM);
  }

  // ---------- find ----------
  find(id: string, text: string, opts: { forward?: boolean; findNext?: boolean; matchCase?: boolean }): void {
    this.wc(id).findInPage(text, {
      forward: opts.forward ?? true,
      findNext: opts.findNext ?? false,
      matchCase: opts.matchCase ?? false,
    });
  }

  stopFind(id: string): void {
    this.wc(id).stopFindInPage('clearSelection');
  }

  // ---------- events from page views ----------
  private wire(id: string, wc: WebContents): void {
    const patchNav = (): void => {
      if (wc.isDestroyed()) return;
      const h = wc.navigationHistory;
      this.state.update(id, { canGoBack: h.canGoBack(), canGoForward: h.canGoForward(), zoom: wc.getZoomFactor() });
    };

    // The failed load leaves its own history entry right before the error page; drop it so Back skips it.
    const dropFailedEntry = (failed: string): void => {
      try {
        const h = wc.navigationHistory;
        const i = h.getActiveIndex();
        const prev = i > 0 ? h.getEntryAtIndex(i - 1) : null;
        if (prev && prev.url === failed) h.removeEntryAtIndex(i - 1);
      } catch {
        /* best effort */
      }
    };

    // A deferred (never shown) tab that only holds the TEST-ONLY blank document must not overwrite its saved URL.
    const blankPlaceholder = (): boolean => !!this.runtimes.get(id)?.pendingUrl && wc.getURL() === 'about:blank';
    const applyUrl = (rawUrl: string): void => {
      const rt = this.runtimes.get(id);
      if (!rt || blankPlaceholder()) return;
      if (rawUrl.startsWith('devbrowser://error')) {
        // Show the URL that failed in the address bar, keep the real one for reload.
        let failed = '';
        try {
          failed = new URL(rawUrl).searchParams.get('url') ?? '';
        } catch {
          /* ignore */
        }
        if (isAllowedPageNavigation(failed)) {
          rt.failedUrl = failed;
          dropFailedEntry(failed);
          this.state.update(id, { url: failed, security: 'error', title: 'Page could not be loaded' });
          return;
        }
      } else {
        rt.failedUrl = null;
      }
      this.state.update(id, { url: rawUrl, security: securityKindForUrl(rawUrl) });
    };

    wc.on('page-title-updated', (_e, title) => {
      if (blankPlaceholder()) return;
      this.state.update(id, { title });
      const rt = this.runtimes.get(id);
      if (rt?.lastVisitId) this.host.updateVisitTitle(rt.lastVisitId, title);
      this.scheduleEmit();
    });
    wc.on('page-favicon-updated', (_e, favicons) => {
      const first = favicons.find((f) => f.startsWith('https://') || f.startsWith('http://')) ?? null;
      this.state.update(id, { faviconUrl: first });
      this.scheduleEmit();
    });
    wc.on('did-start-loading', () => {
      if (blankPlaceholder()) return;
      this.state.update(id, { loading: true });
      this.scheduleEmit();
    });
    wc.on('did-stop-loading', () => {
      const rt = this.runtimes.get(id);
      if (rt?.restoreZoom) {
        wc.setZoomFactor(rt.restoreZoom);
        rt.restoreZoom = null;
      }
      if (rt?.lastVisitId) {
        const t = wc.getTitle();
        if (t) this.host.updateVisitTitle(rt.lastVisitId, t);
      }
      // A navigation that turned into a download never commits: show (and persist) the page we are still on,
      // otherwise session restore would re-download the file.
      const cur = wc.getURL();
      if (rt && !blankPlaceholder() && !rt.failedUrl && cur && !cur.startsWith('devbrowser://error') && isAllowedUserNavigation(cur) && cur !== this.state.get(id)?.url) {
        this.state.update(id, { url: cur, security: securityKindForUrl(cur) });
      }
      patchNav();
      this.state.update(id, { loading: false });
      this.scheduleEmit();
    });
    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) {
        this.state.update(id, { faviconUrl: null, popupsBlocked: 0 });
        // A new document replaces the one a permission prompt was about.
        this.host.pageGone(wc.id, false);
        this.host.pageNavigating?.(id);
      }
    });
    wc.on('did-finish-load', () => this.host.pageLoaded?.(id));
    wc.on('context-menu', (_e, params) => {
      if (params.selectionText.trim()) this.host.pageSelectionMenu?.(id, params.selectionText);
    });
    // History: one visit per committed main-frame navigation. The guard against incognito partitions lives in
    // HistoryService; here we only skip failed loads (HTTP status 0) and same-URL fragment changes.
    const recordVisit = (url: string): void => {
      const rt = this.runtimes.get(id);
      if (!rt) return;
      const transition = rt.pendingTransition ?? 'link';
      rt.pendingTransition = null;
      const visitUrl = url.split('#')[0] ?? url;
      if (rt.lastVisitUrl === visitUrl && transition === 'link') return;
      rt.lastVisitUrl = visitUrl;
      rt.lastVisitId = this.host.recordVisit(this.partition, url, transition);
    };
    wc.on('did-navigate', (_e, url, httpResponseCode) => {
      if (blankPlaceholder()) return;
      applyUrl(url);
      patchNav();
      if (!this.state.get(id)?.title) this.state.update(id, { title: url });
      if (httpResponseCode > 0) recordVisit(url);
      this.scheduleEmit();
    });
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (!isMainFrame) return;
      applyUrl(url);
      patchNav();
      recordVisit(url);
      this.scheduleEmit();
    });
    wc.on('did-fail-load', (_e, code, description, validatedUrl, isMainFrame) => {
      // -3 = ERR_ABORTED (superseded navigation, user stop): not an error to show.
      if (!isMainFrame || code === -3) return;
      if (!isAllowedPageNavigation(validatedUrl)) return;
      if (this.runtimes.get(id)?.downloadUrls.has(validatedUrl)) return;
      void wc.loadURL(errorPageUrl(validatedUrl, description, code)).catch(() => {});
    });
    // Sad tab: the page's process died (crash, out of memory, killed). The tab stays, shows the error page with a
    // "Try again" link and reloads on demand; other tabs are unaffected. Never auto-reloads (no crash loops).
    wc.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit') return;
      const failed = this.state.get(id)?.url ?? '';
      this.state.update(id, { loading: false });
      if (isAllowedPageNavigation(failed)) {
        void wc.loadURL(errorPageUrl(failed, sadTabMessage(details.reason), 0)).catch(() => {});
      }
    });
    wc.on('found-in-page', (_e, result) => {
      this.host.emitFind({ tabId: id, activeMatchOrdinal: result.activeMatchOrdinal, matches: result.matches });
    });
    wc.on('enter-html-full-screen', () => {
      if (this.state.active === id) this.host.setHtmlFullscreen(true);
    });
    wc.on('leave-html-full-screen', () => {
      if (this.state.active === id) this.host.setHtmlFullscreen(false);
    });
    wc.on('before-mouse-event', (_e, mouse) => {
      if (mouse.type === 'mouseDown') {
        this.host.userGesture(id);
        this.host.pageInteraction();
      }
    });
    wc.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown') this.host.userGesture(id);
      const cmd = matchShortcut(input);
      if (cmd) {
        event.preventDefault();
        this.host.onShortcut(cmd);
      }
    });
    wc.setWindowOpenHandler((details) => {
      // Never create native windows from page content. Allowed http(s) opens become managed tabs.
      // Order: scheme policy, pop-up permission (user gesture / per-site setting), then the rate limiter.
      if (isAllowedPageNavigation(details.url) && this.host.popupDecision(id, wc.getURL()) === 'block') {
        queueMicrotask(() => this.notePopupBlocked(id));
        return { action: 'deny' };
      }
      if (isAllowedPageNavigation(details.url) && this.allowPopup()) {
        const background = details.disposition === 'background-tab';
        queueMicrotask(() => {
          if (this.state.has(id)) this.create({ url: details.url, activate: !background, openerTabId: id, afterTabId: id });
        });
      }
      return { action: 'deny' };
    });
  }

  private allowPopup(): boolean {
    const now = Date.now();
    while (this.popupTimes.length > 0 && now - (this.popupTimes[0] ?? 0) > POPUP_WINDOW_MS) this.popupTimes.shift();
    if (this.popupTimes.length >= POPUP_MAX_PER_WINDOW) return false;
    this.popupTimes.push(now);
    return true;
  }

  /** Coalesces bursts of state changes into a single event per tick. */
  private scheduleEmit(): void {
    if (this.emitScheduled) return;
    this.emitScheduled = true;
    setTimeout(() => {
      this.emitScheduled = false;
      this.host.emitTabs(this.snapshot());
    }, 16);
  }
}
