import { BaseWindow, Menu, WebContentsView, dialog, nativeTheme, type MenuItemConstructorOptions, type WebContents } from 'electron';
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
import { hostnameOf, exactOrigin } from '../../../shared/privacy/origin';
import type { PanelAction, PanelState, ShieldPopupState } from '../../../shared/privacy/types';
import type { PermissionManager, PermissionPrompter, PopupGate, PromptAnswer, PromptRequest } from '../permissions/permission-manager';
import { PromptQueue } from '../permissions/prompt-queue';
import { PanelOverlay } from '../privacy/panel-overlay';
import type { ShieldManager } from '../shield/shield-manager';
import { registerRole } from '../security/guards';
import { TabManager, type TabHost } from '../tabs/tab-manager';
import { computeLayout } from './layout';
import type { SettingsStore } from './settings';
import type { Session } from 'electron';

const DEFAULT_TOP_INSET = 80;

const TITLEBAR_HEIGHT = 38;

function overlayColors(incognito = false): { color: string; symbolColor: string } {
  if (incognito) return { color: '#1d1233', symbolColor: '#eadcff' };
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
  /** Shield popup / permission prompt panel. */
  panelPreloadPath: string;
  panelUrl: string;
  /** True for an incognito window: nothing it does is persisted (see incognito-session.ts). */
  incognito: boolean;
  privacy: WindowPrivacy;
  /** Opens a new incognito window (Ctrl+Shift+N). */
  openIncognitoWindow(): void;
  /** Called once after the window is closed and its views are released (incognito cleanup). */
  onClosed?: () => void;
}

/** Privacy collaborators of one window. */
export interface WindowPrivacy {
  shield: ShieldManager;
  /** Site allowlist (the per-site shield switch). */
  shieldSites: { isAllowlisted(host: string): boolean; setSiteEnabled(host: string, enabled: boolean): void };
  /** Permission decisions for this window's session (SQLite-backed, or memory only when incognito). */
  permissions: PermissionManager;
  popups: PopupGate;
}

const SHIELD_PANEL = { width: 320, height: 372 };
const PERMISSION_PANEL = { width: 392, height: 196 };

/**
 * Owns the BaseWindow: the chrome UI view, the active page view, layout,
 * shortcut dispatch and the native menus. One window in Part A.
 */
export class BrowserCore implements TabHost {
  readonly window: BaseWindow;
  readonly chromeView: WebContentsView;
  readonly tabs: TabManager;
  readonly overlay: SuggestOverlay;
  readonly panel: PanelOverlay;
  readonly incognito: boolean;
  private readonly promptQueue: PromptQueue;
  private readonly disposers: (() => void)[] = [];
  private topInset = DEFAULT_TOP_INSET;
  private htmlFullscreen = false;
  private wasFullscreenBeforeHtml = false;

  constructor(private readonly opts: BrowserCoreOptions) {
    this.incognito = opts.incognito;
    this.window = new BaseWindow({
      width: 1280,
      height: 820,
      minWidth: 520,
      minHeight: 360,
      show: false,
      title: opts.incognito ? 'DevBrowser (Private)' : 'DevBrowser',
      backgroundColor: opts.incognito ? '#1d1233' : nativeTheme.shouldUseDarkColors ? '#14161c' : '#f6f7fb',
      titleBarStyle: 'hidden',
      titleBarOverlay: { ...overlayColors(opts.incognito), height: TITLEBAR_HEIGHT },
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
    this.panel = new PanelOverlay({ window: this.window, session: opts.uiSession, preloadPath: opts.panelPreloadPath, url: opts.panelUrl });
    this.promptQueue = new PromptQueue((cur, queued) => this.onPromptChange(cur, queued));

    const { bookmarks, history } = opts.services;
    this.disposers.push(
      bookmarks.onChange(() => {
        this.tabs.refresh();
        this.tabs.sendToInternalPages(['bookmarks', 'newtab'], 'data:changed', 'bookmarks');
      }),
      history.onChange(() => this.tabs.sendToInternalPages(['history'], 'data:changed', 'history')),
      // Blocked counters of the visible tab change: refresh the toolbar badge (and the popup if it is open).
      opts.privacy.shield.onStats((wcId) => {
        if (this.tabs.tabIdForWebContentsId(wcId)) {
          this.tabs.refresh();
          if (this.panel.current?.kind === 'shield') this.refreshShieldPopup();
        }
      }),
    );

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
      if (this.incognito) return; // incognito windows never write a session snapshot or the shutdown flag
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
      this.promptQueue.cancelAll();
      for (const d of this.disposers.splice(0)) d();
      this.overlay.destroy();
      this.panel.destroy();
      this.tabs.destroyAll();
      this.opts.onClosed?.();
    });

    this.applyLayout();
  }

  async start(): Promise<void> {
    this.applyTheme();
    if (this.incognito) this.tabs.create({ activate: true });
    else await this.openInitialTabs();
    const ui = new URL(this.opts.uiUrl);
    if (this.incognito) ui.searchParams.set('incognito', '1');
    await this.chromeView.webContents.loadURL(ui.href);
    this.window.show();
  }

  get services(): AppServices {
    return this.opts.services;
  }

  /** True if `wc` is one of this window's views (chrome, popups, tabs). */
  owns(wc: WebContents): boolean {
    return (
      this.chromeView.webContents === wc ||
      this.overlay.webContents === wc ||
      this.panel.webContents === wc ||
      this.tabs.tabIdForWebContents(wc) !== null
    );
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
    this.window.setBackgroundColor(this.incognito ? '#1d1233' : nativeTheme.shouldUseDarkColors ? '#14161c' : '#f6f7fb');
    // setTitleBarOverlay is only meaningful where the overlay exists (Windows/Linux).
    if (process.platform !== 'darwin') this.window.setTitleBarOverlay({ ...overlayColors(this.incognito), height: TITLEBAR_HEIGHT });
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
    if (!this.incognito) this.opts.services.sessionWriter.schedule(snapshot.tabs, snapshot.activeId);
    // The active tab decides which permission prompt is visible and whether the shield popup is stale.
    const activeWc = snapshot.activeId ? this.tabs.webContentsIdOf(snapshot.activeId) : null;
    if (activeWc !== this.lastActiveWc) {
      this.lastActiveWc = activeWc;
      if (this.panel.current?.kind === 'shield') this.panel.hide();
      this.promptQueue.setVisible(activeWc);
    }
  }
  private lastActiveWc: number | null = null;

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

  // ---------- DevShield / permissions (TabHost + panel) ----------
  shieldInfo(wcId: number, url: string): { blocked: number; on: boolean } {
    const { shield } = this.opts.privacy;
    return { blocked: shield.tabStats(wcId).total, on: shield.protectionActive(hostnameOf(url)) };
  }

  resetShield(wcId: number): void {
    this.opts.privacy.shield.resetTab(wcId);
  }

  popupDecision(tabId: string, openerUrl: string): 'allow' | 'block' {
    return this.opts.privacy.popups.decide(tabId, openerUrl);
  }

  userGesture(tabId: string): void {
    this.opts.privacy.popups.recordGesture(tabId);
  }

  pageInteraction(): void {
    // Clicking into the page dismisses the shield popup (a permission prompt stays until answered).
    if (this.panel.current?.kind === 'shield') this.panel.hide();
  }

  pageGone(wcId: number, destroyed: boolean): void {
    this.promptQueue.cancelFor(wcId);
    if (destroyed) this.opts.privacy.shield.forget(wcId);
  }

  /** The prompter this window offers to its PermissionManager. */
  readonly prompter: PermissionPrompter = { ask: (req: PromptRequest) => this.promptQueue.enqueue(req) };

  private onPromptChange(cur: { id: string; origin: string; kinds: PromptRequest['kinds']; incognito: boolean } | null, queued: number): void {
    if (this.window.isDestroyed()) return;
    if (cur) {
      const state: PanelState = { kind: 'permission', prompt: { id: cur.id, origin: cur.origin, kinds: cur.kinds, incognito: cur.incognito, queued } };
      void this.panel.show(state, { x: 16, y: this.topInset + 4, ...PERMISSION_PANEL });
    } else if (this.panel.current?.kind === 'permission') {
      this.panel.hide();
    }
  }

  private shieldPopupState(): ShieldPopupState {
    const { shield, shieldSites, popups: _p } = this.opts.privacy;
    const id = this.tabs.activeTabId();
    const tab = id ? this.tabs.getTab(id) : undefined;
    const wcId = id ? this.tabs.webContentsIdOf(id) : null;
    const host = tab ? hostnameOf(tab.url) : null;
    return {
      host,
      applicable: host !== null,
      globalEnabled: shield.protectionActive(null),
      siteEnabled: host ? !shieldSites.isAllowlisted(host) : true,
      stats: wcId !== null ? shield.tabStats(wcId) : { ads: 0, trackers: 0, other: 0, total: 0 },
      activeRules: shield.matcher.activeRules,
      popupsBlocked: tab?.popupsBlocked ?? 0,
      incognito: this.incognito,
    };
  }

  private refreshShieldPopup(): void {
    this.panel.update({ kind: 'shield', shield: this.shieldPopupState() });
  }

  /** Toolbar shield button: toggles the popup. (x, y) = bottom-right corner of the button, in window coordinates. */
  toggleShieldPopup(x: number, y: number): void {
    if (this.panel.current?.kind === 'shield') {
      this.panel.hide();
      return;
    }
    if (this.panel.current?.kind === 'permission') return; // a prompt has priority
    this.overlay.close();
    void this.panel.show({ kind: 'shield', shield: this.shieldPopupState() }, { x: x - SHIELD_PANEL.width, y, ...SHIELD_PANEL });
  }

  handlePanelAction(action: PanelAction): void {
    const { shieldSites, permissions } = this.opts.privacy;
    const id = this.tabs.activeTabId();
    const tab = id ? this.tabs.getTab(id) : undefined;
    switch (action.type) {
      case 'shield-set-site': {
        const host = tab ? hostnameOf(tab.url) : null;
        if (!host || !id) return;
        shieldSites.setSiteEnabled(host, action.enabled);
        this.refreshShieldPopup();
        this.tabs.reload(id); // the page must be requested again for the change to show
        this.tabs.refresh();
        this.tabs.sendToInternalPages(['settings'], 'data:changed', 'shield');
        break;
      }
      case 'shield-open-settings':
        this.panel.hide();
        this.tabs.openInternal('settings', '/privacy');
        break;
      case 'shield-allow-popups': {
        const origin = tab ? exactOrigin(tab.url) : null;
        // In a private window the PermissionManager's store is memory-only, so this never reaches the disk.
        if (origin) permissions.setDecision(origin, 'popups', 'allow');
        this.refreshShieldPopup();
        this.tabs.sendToInternalPages(['settings'], 'data:changed', 'permissions');
        break;
      }
      case 'permission-answer': {
        const a: PromptAnswer = { decision: action.decision, remember: action.remember };
        this.promptQueue.answer(action.id, a);
        this.tabs.sendToInternalPages(['settings'], 'data:changed', 'permissions');
        break;
      }
      case 'close':
        if (this.panel.current?.kind === 'shield') this.panel.hide();
        break;
    }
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
      case 'new-incognito-window':
        this.opts.openIncognitoWindow();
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
      { label: 'New incognito window', accelerator: 'Ctrl+Shift+N', click: () => this.onShortcut('new-incognito-window') },
      { type: 'separator' },
      { label: 'Bookmark this page', accelerator: 'Ctrl+D', click: () => this.onShortcut('bookmark-page') },
      { label: 'Bookmarks', accelerator: 'Ctrl+Shift+O', click: () => this.onShortcut('open-bookmarks') },
      { label: 'History', accelerator: 'Ctrl+H', click: () => this.onShortcut('open-history') },
      { label: 'Downloads', accelerator: 'Ctrl+J', click: () => this.onShortcut('open-downloads') },
      { label: 'Settings and privacy', click: () => this.tabs.openInternal('settings', '/privacy') },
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
