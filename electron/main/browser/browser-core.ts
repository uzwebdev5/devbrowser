import { BaseWindow, Menu, WebContentsView, dialog, nativeTheme, type MenuItemConstructorOptions } from 'electron';
import type { SearchEngine } from '../../../shared/address-bar/search-engines';
import type { HistoryTransition } from '../../../shared/data/types';
import { normalizeBookmarkUrl } from '../../../shared/bookmarks/url';
import { SuggestOverlay } from '../address-bar/suggest-overlay';
import type { AppServices } from '../services';
import { matchShortcut, type ShortcutCommand } from '../../../shared/browser/shortcuts';
import type { FindResult, TabsSnapshot, UiCommand } from '../../../shared/browser/types';
import type { EventPayloads } from '../../../shared/ipc/api';
import type { EventChannel } from '../../../shared/ipc/channels';
import type { Theme } from '../../../shared/ipc/contract';
import { registerRole } from '../security/guards';
import { TabManager, type TabHost } from '../tabs/tab-manager';
import { computeLayout } from './layout';
import type { SettingsStore } from './settings';
import type { Session } from 'electron';

const DEFAULT_TOP_INSET = 80;

const TITLEBAR_HEIGHT = 38;

function overlayColors(): { color: string; symbolColor: string } {
  return nativeTheme.shouldUseDarkColors
    ? { color: '#14161c', symbolColor: '#e6e8ee' }
    : { color: '#eceef4', symbolColor: '#1b1e27' };
}

export interface BrowserCoreOptions {
  preloadPath: string;
  overlayPreloadPath: string;
  pagesPreloadPath: string;
  uiSession: Session;
  browsingSession: Session;
  /** Electron partition name of `browsingSession` (persistent => history/session are stored). */
  browsingPartition: string;
  settings: SettingsStore;
  services: AppServices;
  /** URL of the chrome UI (dev server in dev, devbrowser://app/ in prod). */
  uiUrl: string;
  /** URL of the suggestion overlay entry. */
  overlayUrl: string;
}

/**
 * Owns the BaseWindow: the chrome UI view, the active page view, layout,
 * shortcut dispatch and the native menus. One window in Part A.
 */
export class BrowserCore implements TabHost {
  readonly window: BaseWindow;
  readonly chromeView: WebContentsView;
  readonly tabs: TabManager;
  readonly overlay: SuggestOverlay;
  private topInset = DEFAULT_TOP_INSET;
  private htmlFullscreen = false;
  private wasFullscreenBeforeHtml = false;

  constructor(private readonly opts: BrowserCoreOptions) {
    this.window = new BaseWindow({
      width: 1280,
      height: 820,
      minWidth: 520,
      minHeight: 360,
      show: false,
      title: 'DevBrowser',
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#14161c' : '#f6f7fb',
      titleBarStyle: 'hidden',
      titleBarOverlay: { ...overlayColors(), height: TITLEBAR_HEIGHT },
    });

    this.chromeView = new WebContentsView({
      webPreferences: {
        preload: opts.preloadPath,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        session: opts.uiSession,
      },
    });
    registerRole(this.chromeView.webContents, 'chrome');
    this.window.contentView.addChildView(this.chromeView);

    this.tabs = new TabManager(opts.browsingSession, this, opts.browsingPartition, opts.pagesPreloadPath);
    this.overlay = new SuggestOverlay({
      window: this.window,
      session: opts.uiSession,
      preloadPath: opts.overlayPreloadPath,
      url: opts.overlayUrl,
      suggest: opts.services.suggest,
      navigate: (url) => this.navigateActive(url),
    });

    const { bookmarks, history } = opts.services;
    bookmarks.onChange(() => {
      this.tabs.refresh();
      this.tabs.sendToInternalPages(['bookmarks', 'newtab'], 'data:changed', 'bookmarks');
    });
    history.onChange(() => this.tabs.sendToInternalPages(['history'], 'data:changed', 'history'));

    this.chromeView.webContents.on('before-input-event', (event, input) => {
      const cmd = matchShortcut(input);
      if (cmd) {
        event.preventDefault();
        this.onShortcut(cmd);
      }
    });

    this.window.on('resize', () => this.applyLayout());
    this.window.on('enter-full-screen', () => this.emitWindowState());
    this.window.on('leave-full-screen', () => this.emitWindowState());
    nativeTheme.on('updated', () => this.applyTheme());
    // Orderly shutdown: write the freshest snapshot (not the debounced one) and mark the exit clean.
    this.window.on('close', () => {
      const snap = this.tabs.snapshot();
      this.opts.services.sessionWriter.closeWith(snap.tabs, snap.activeId);
      try {
        this.opts.services.settings.set('session.clean_shutdown', true);
      } catch {
        /* database already closed */
      }
    });
    // On 'closed' the window and its contentView are already destroyed (Windows): only release views, never
    // touch the window (TabManager asks isWindowDestroyed()).
    this.window.on('closed', () => {
      this.overlay.destroy();
      this.tabs.destroyAll();
    });

    this.applyLayout();
  }

  async start(): Promise<void> {
    this.applyTheme();
    await this.openInitialTabs();
    await this.chromeView.webContents.loadURL(this.opts.uiUrl);
    this.window.show();
  }

  /**
   * Startup: restore the previous session (`startup.mode` = continue, the default) or open a New Tab. In `newtab`
   * mode after an unclean exit the user is asked first; tabs are never silently reopened then.
   */
  private async openInitialTabs(): Promise<void> {
    const { settings, session } = this.opts.services;
    const wasClean = settings.get('session.clean_shutdown');
    settings.set('session.clean_shutdown', false);
    let plan = { tabs: [] as ReturnType<typeof session.load>['tabs'], activeIndex: 0 };
    try {
      plan = session.load();
    } catch (err) {
      console.error('[session] could not read the saved session:', err instanceof Error ? err.message : '');
    }
    let restore = plan.tabs.length > 0;
    if (restore && settings.get('startup.mode') === 'newtab') {
      restore = false;
      if (!wasClean) {
        const { response } = await dialog.showMessageBox({
          type: 'question',
          buttons: ['Restore tabs', 'Start fresh'],
          defaultId: 0,
          cancelId: 1,
          message: 'DevBrowser closed unexpectedly.',
          detail: `Restore the ${plan.tabs.length} tab(s) that were open?`,
        });
        restore = response === 0;
      }
    }
    if (!(restore && this.tabs.restore(plan.tabs, plan.activeIndex))) this.tabs.create({ activate: true });
  }

  // ---------- layout ----------
  isWindowDestroyed(): boolean {
    return this.window.isDestroyed();
  }

  private applyLayout(): void {
    if (this.window.isDestroyed()) return;
    const [width, height] = this.window.getContentSize();
    const layout = computeLayout({
      width: width ?? 0,
      height: height ?? 0,
      topInset: this.topInset,
      htmlFullscreen: this.htmlFullscreen,
    });
    this.chromeView.setBounds(layout.chrome);
    this.chromeView.setVisible(layout.chromeVisible);
    this.tabs.activeView()?.setBounds(layout.content);
  }

  setTopInset(top: number): void {
    this.topInset = top;
    this.applyLayout();
  }

  setHtmlFullscreen(on: boolean): void {
    if (on === this.htmlFullscreen || this.window.isDestroyed()) return;
    this.htmlFullscreen = on;
    if (on) {
      this.wasFullscreenBeforeHtml = this.window.isFullScreen();
      if (!this.wasFullscreenBeforeHtml) this.window.setFullScreen(true);
    } else if (!this.wasFullscreenBeforeHtml) {
      this.window.setFullScreen(false);
    }
    this.applyLayout();
  }

  toggleFullscreen(): void {
    if (this.htmlFullscreen || this.window.isDestroyed()) return;
    this.window.setFullScreen(!this.window.isFullScreen());
  }

  private emitWindowState(): void {
    if (this.window.isDestroyed()) return;
    this.send('window:state', { fullscreen: this.window.isFullScreen() });
  }

  private applyTheme(): void {
    if (this.window.isDestroyed()) return;
    nativeTheme.themeSource = this.opts.settings.get().theme;
    this.window.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#14161c' : '#f6f7fb');
    // setTitleBarOverlay is only meaningful where the overlay exists (Windows/Linux).
    if (process.platform !== 'darwin') this.window.setTitleBarOverlay({ ...overlayColors(), height: TITLEBAR_HEIGHT });
  }

  // ---------- TabHost ----------
  attachContentView(view: WebContentsView): void {
    if (this.window.isDestroyed()) return;
    this.window.contentView.addChildView(view);
    const [width, height] = this.window.getContentSize();
    view.setBounds(
      computeLayout({ width: width ?? 0, height: height ?? 0, topInset: this.topInset, htmlFullscreen: this.htmlFullscreen }).content,
    );
  }

  detachContentView(view: WebContentsView): void {
    if (this.window.isDestroyed()) return;
    this.window.contentView.removeChildView(view);
  }

  focusChrome(): void {
    this.chromeView.webContents.focus();
  }

  emitTabs(snapshot: TabsSnapshot): void {
    this.send('tabs:state', snapshot);
    this.opts.services.sessionWriter.schedule(snapshot.tabs, snapshot.activeId);
  }

  /** Download state changed: toolbar indicator + any open downloads page. */
  emitDownloads(): void {
    const { downloads } = this.opts.services;
    this.send('downloads:summary', downloads.summary());
    this.tabs.sendToInternalPages(['downloads'], 'downloads:updated', downloads.list());
  }

  navigateActive(url: string): void {
    const active = this.tabs.activeTabId();
    if (!active) return;
    this.tabs.navigate(active, url, 'typed');
    this.tabs.activeView()?.webContents.focus();
  }

  /** Ctrl+D / star: bookmark or un-bookmark the page of a tab. Only http(s) pages can be bookmarked. */
  toggleBookmark(tabId: string): { bookmarked: boolean } {
    const tab = this.tabs.getTab(tabId);
    if (!tab || !normalizeBookmarkUrl(tab.url)) return { bookmarked: false };
    const r = this.opts.services.bookmarks.toggle(tab.url, tab.title);
    this.tabs.refresh();
    return { bookmarked: r.bookmarked };
  }

  emitFind(result: FindResult): void {
    this.send('find:result', result);
  }

  getSearchEngine(): SearchEngine {
    return this.opts.services.engines.current();
  }

  isBookmarked(url: string): boolean {
    return this.opts.services.bookmarks.isBookmarked(url);
  }

  recordVisit(partition: string, url: string, transition: HistoryTransition): string | null {
    try {
      return this.opts.services.history.recordVisit({ partition, url, transition });
    } catch (err) {
      console.error('[history] could not record visit:', err instanceof Error ? err.message : '');
      return null;
    }
  }

  updateVisitTitle(visitId: string, title: string): void {
    try {
      this.opts.services.history.updateTitle(visitId, title);
    } catch {
      /* best effort */
    }
  }

  async confirmClosePinned(): Promise<boolean> {
    const { response } = await dialog.showMessageBox(this.window, {
      type: 'question',
      buttons: ['Close tab', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: 'Close this pinned tab?',
    });
    return response === 0;
  }

  send<E extends EventChannel>(channel: E, payload: EventPayloads[E]): void {
    const wc = this.chromeView.webContents;
    if (!wc.isDestroyed()) wc.send(channel, payload);
  }

  private sendUi(command: UiCommand): void {
    this.focusChrome();
    this.send('ui:command', command);
  }

  // ---------- commands (shortcuts + menus) ----------
  onShortcut(command: ShortcutCommand): void {
    const active = this.tabs.activeTabId();
    switch (command) {
      case 'new-tab':
        this.tabs.create({ activate: true });
        this.sendUi('focus-address');
        break;
      case 'close-tab':
        if (active) void this.tabs.requestClose(active);
        break;
      case 'reopen-closed-tab':
        this.tabs.reopenClosed();
        break;
      case 'next-tab':
        this.tabs.cycle(1);
        break;
      case 'previous-tab':
        this.tabs.cycle(-1);
        break;
      case 'focus-address':
        this.sendUi('focus-address');
        break;
      case 'find':
        this.sendUi('open-find');
        break;
      case 'reload':
        if (active) this.tabs.reload(active);
        break;
      case 'zoom-in':
        if (active) this.tabs.zoomIn(active);
        break;
      case 'zoom-out':
        if (active) this.tabs.zoomOut(active);
        break;
      case 'zoom-reset':
        if (active) this.tabs.zoomReset(active);
        break;
      case 'back':
        if (active) this.tabs.back(active);
        break;
      case 'forward':
        if (active) this.tabs.forward(active);
        break;
      case 'toggle-fullscreen':
        this.toggleFullscreen();
        break;
      case 'bookmark-page':
        if (active) this.toggleBookmark(active);
        break;
      case 'open-history':
        this.tabs.openInternal('history');
        break;
      case 'open-downloads':
        this.tabs.openInternal('downloads');
        break;
      case 'open-bookmarks':
        this.tabs.openInternal('bookmarks');
        break;
    }
  }

  // ---------- native menus (draw above page views) ----------
  openAppMenu(x: number, y: number): void {
    const settings = this.opts.settings;
    const current = settings.get();
    const themeItem = (label: string, theme: Theme): MenuItemConstructorOptions => ({
      label,
      type: 'radio',
      checked: current.theme === theme,
      click: () => {
        settings.set({ theme });
        this.applyTheme();
        this.send('settings:changed', settings.get());
      },
    });
    const template: MenuItemConstructorOptions[] = [
      { label: 'New tab', accelerator: 'Ctrl+T', click: () => this.onShortcut('new-tab') },
      {
        label: 'Reopen closed tab',
        accelerator: 'Ctrl+Shift+T',
        enabled: this.tabs.snapshot().canReopenClosed,
        click: () => this.onShortcut('reopen-closed-tab'),
      },
      { type: 'separator' },
      { label: 'Bookmark this page', accelerator: 'Ctrl+D', click: () => this.onShortcut('bookmark-page') },
      { label: 'Bookmarks', accelerator: 'Ctrl+Shift+O', click: () => this.onShortcut('open-bookmarks') },
      { label: 'History', accelerator: 'Ctrl+H', click: () => this.onShortcut('open-history') },
      { label: 'Downloads', accelerator: 'Ctrl+J', click: () => this.onShortcut('open-downloads') },
      { type: 'separator' },
      { label: 'Find in page', accelerator: 'Ctrl+F', click: () => this.onShortcut('find') },
      { label: 'Zoom in', accelerator: 'Ctrl++', click: () => this.onShortcut('zoom-in') },
      { label: 'Zoom out', accelerator: 'Ctrl+-', click: () => this.onShortcut('zoom-out') },
      { label: 'Reset zoom', accelerator: 'Ctrl+0', click: () => this.onShortcut('zoom-reset') },
      { label: 'Fullscreen', accelerator: 'F11', click: () => this.onShortcut('toggle-fullscreen') },
      { type: 'separator' },
      { label: 'Theme', submenu: [themeItem('Dark', 'dark'), themeItem('Light', 'light'), themeItem('System', 'system')] },
      {
        label: 'Search engine',
        submenu: this.opts.services.engines.list().map((e) => ({
          label: e.name,
          type: 'radio' as const,
          checked: current.searchEngineId === e.id,
          click: () => {
            settings.set({ searchEngineId: e.id });
            this.send('settings:changed', settings.get());
          },
        })),
      },
      {
        label: 'On startup',
        submenu: (['continue', 'newtab'] as const).map((mode) => ({
          label: mode === 'continue' ? 'Restore previous session' : 'Open New Tab page',
          type: 'radio' as const,
          checked: this.opts.services.settings.get('startup.mode') === mode,
          click: () => this.opts.services.settings.set('startup.mode', mode),
        })),
      },
      { type: 'separator' },
      { label: 'Exit', click: () => this.window.close() },
    ];
    Menu.buildFromTemplate(template).popup({ x, y });
  }

  openTabMenu(tabId: string, x: number, y: number): void {
    const tab = this.tabs.getTab(tabId);
    if (!tab) return;
    const template: MenuItemConstructorOptions[] = [
      { label: 'New tab', click: () => this.onShortcut('new-tab') },
      { label: 'Duplicate', click: () => this.tabs.duplicate(tabId) },
      { label: tab.pinned ? 'Unpin tab' : 'Pin tab', click: () => this.tabs.setPinned(tabId, !tab.pinned) },
      { type: 'separator' },
      { label: 'Close tab', click: () => void this.tabs.requestClose(tabId) },
      {
        label: 'Reopen closed tab',
        enabled: this.tabs.snapshot().canReopenClosed,
        click: () => this.tabs.reopenClosed(),
      },
    ];
    Menu.buildFromTemplate(template).popup({ x, y });
  }
}
