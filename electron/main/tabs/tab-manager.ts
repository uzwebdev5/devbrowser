import { WebContentsView, type WebContents, type Session } from 'electron';
import type { ClosedTabRecord } from './tab-state';
import { TabState } from './tab-state';
import type { FindResult, TabDto, TabsSnapshot } from '../../../shared/browser/types';
import { matchShortcut, type ShortcutCommand } from '../../../shared/browser/shortcuts';
import { DEFAULT_ZOOM, zoomIn, zoomOut } from '../../../shared/browser/zoom';
import { getSearchEngine } from '../../../shared/address-bar/search-engines';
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

/** What the TabManager needs from the window that hosts the page views. */
export interface TabHost {
  attachContentView(view: WebContentsView): void;
  detachContentView(view: WebContentsView): void;
  focusChrome(): void;
  setHtmlFullscreen(on: boolean): void;
  onShortcut(command: ShortcutCommand): void;
  emitTabs(snapshot: TabsSnapshot): void;
  emitFind(result: FindResult): void;
  getSearchEngineId(): string;
  confirmClosePinned(): Promise<boolean>;
}

interface Runtime {
  view: WebContentsView;
  /** Real URL to retry when the tab shows the internal error page. */
  failedUrl: string | null;
}

const POPUP_WINDOW_MS = 3000;
const POPUP_MAX_PER_WINDOW = 5;

export class TabManager {
  private readonly state = new TabState();
  private readonly runtimes = new Map<string, Runtime>();
  private attachedId: string | null = null;
  private emitScheduled = false;
  private readonly popupTimes: number[] = [];

  constructor(
    private readonly session: Session,
    private readonly host: TabHost,
  ) {}

  // ---------- queries ----------
  snapshot(): TabsSnapshot {
    return this.state.snapshot();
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
  create(opts: { url?: string; activate?: boolean; openerTabId?: string | null; afterTabId?: string | null; pinned?: boolean } = {}): TabDto {
    const url = opts.url ?? NEW_TAB_URL;
    if (!isAllowedUserNavigation(url)) throw new IpcHandlerError('INVALID_ARGUMENT', 'URL not allowed');
    const id = this.state.create({ ...opts, url });
    const view = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        session: this.session,
        // Untrusted content: no preload, no exposed APIs.
        spellcheck: true,
      },
    });
    registerRole(view.webContents, 'tab');
    this.runtimes.set(id, { view, failedUrl: null });
    this.wire(id, view.webContents);
    void view.webContents.loadURL(url).catch(() => {
      /* failures are surfaced through did-fail-load */
    });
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
      this.host.detachContentView(rt.view);
      this.attachedId = null;
    }
    const wc = rt.view.webContents;
    if (!wc.isDestroyed()) {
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

  destroyAll(): void {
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
    rt.view.webContents.focus();
  }

  /** Called by the window layout code so the active view is always sized correctly. */
  activeView(): WebContentsView | null {
    return this.attachedId ? (this.runtimes.get(this.attachedId)?.view ?? null) : null;
  }

  // ---------- navigation ----------
  navigate(id: string, input: string): void {
    const wc = this.wc(id);
    const engine = getSearchEngine(this.host.getSearchEngineId());
    const resolved = resolveInput(input, engine);
    if (resolved.kind === 'invalid') {
      throw new IpcHandlerError('INVALID_ARGUMENT', `Cannot navigate: ${resolved.reason}`);
    }
    if (!isAllowedUserNavigation(resolved.url)) throw new IpcHandlerError('INVALID_ARGUMENT', 'URL not allowed');
    const rt = this.runtimes.get(id);
    if (rt) rt.failedUrl = null;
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
    const failed = this.runtimes.get(id)?.failedUrl;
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

    const applyUrl = (rawUrl: string): void => {
      const rt = this.runtimes.get(id);
      if (!rt) return;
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
      this.state.update(id, { title });
      this.scheduleEmit();
    });
    wc.on('page-favicon-updated', (_e, favicons) => {
      const first = favicons.find((f) => f.startsWith('https://') || f.startsWith('http://')) ?? null;
      this.state.update(id, { faviconUrl: first });
      this.scheduleEmit();
    });
    wc.on('did-start-loading', () => {
      this.state.update(id, { loading: true });
      this.scheduleEmit();
    });
    wc.on('did-stop-loading', () => {
      patchNav();
      this.state.update(id, { loading: false });
      this.scheduleEmit();
    });
    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) {
        this.state.update(id, { faviconUrl: null });
      }
    });
    wc.on('did-navigate', (_e, url) => {
      applyUrl(url);
      patchNav();
      if (!this.state.get(id)?.title) this.state.update(id, { title: url });
      this.scheduleEmit();
    });
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (!isMainFrame) return;
      applyUrl(url);
      patchNav();
      this.scheduleEmit();
    });
    wc.on('did-fail-load', (_e, code, description, validatedUrl, isMainFrame) => {
      // -3 = ERR_ABORTED (superseded navigation, user stop): not an error to show.
      if (!isMainFrame || code === -3) return;
      if (!isAllowedPageNavigation(validatedUrl)) return;
      void wc.loadURL(errorPageUrl(validatedUrl, description, code)).catch(() => {});
    });
    wc.on('render-process-gone', (_e, details) => {
      const failed = this.state.get(id)?.url ?? '';
      if (isAllowedPageNavigation(failed)) {
        void wc.loadURL(errorPageUrl(failed, `The page process ended (${details.reason})`, 0)).catch(() => {});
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
    wc.on('before-input-event', (event, input) => {
      const cmd = matchShortcut(input);
      if (cmd) {
        event.preventDefault();
        this.host.onShortcut(cmd);
      }
    });
    wc.setWindowOpenHandler((details) => {
      // Never create native windows from page content. Allowed http(s) opens become managed tabs.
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
      this.host.emitTabs(this.state.snapshot());
    }, 16);
  }
}
