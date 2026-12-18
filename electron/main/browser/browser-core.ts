import { BaseWindow, Menu, WebContentsView, clipboard, dialog, nativeTheme, type MenuItemConstructorOptions, type WebContents } from 'electron';
import type { SearchEngine } from '../../../shared/address-bar/search-engines';
import type { HistoryTransition } from '../../../shared/data/types';
import { normalizeBookmarkUrl } from '../../../shared/bookmarks/url';
import { SuggestOverlay } from '../address-bar/suggest-overlay';
import type { AppServices } from '../services';
import { matchShortcut, type ShortcutCommand } from '../../../shared/browser/shortcuts';
import type { FindResult, RecoveryBarState, TabsSnapshot, UiCommand } from '../../../shared/browser/types';
import type { SessionService } from '../session/session-service';
import { NEW_TAB_URL } from '../../../shared/address-bar/url-policy';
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
import { IpcHandlerError } from '../ipc/registry';
import type { SaveLoginPromptState } from '../../../shared/vault/types';
import type { WorkspaceDeleteTarget, WorkspaceDto, WorkspacesState } from '../../../shared/workspaces/types';
import type { WorkspaceService } from '../workspaces/workspace-service';
import type { WorkspaceSessions } from '../workspaces/workspace-sessions';
import type { VaultController } from '../vault/vault-controller';
import { AiSidebar } from '../ai/ai-sidebar';
import { MemoryConversationStore, type ConversationStore } from '../ai/conversation-store';
import { WebContentsPageHost } from '../ai/electron-page-host';
import { readPage } from '../ai/page-host';
import type { SendContext } from '../ai/ai-service';
import { PageTranslator } from '../translate/page-translator';
import { isAllowedPageNavigation } from '../../../shared/address-bar/url-policy';
import type { AiEvent, ConsentAnswer, ConsentPromptState, TranslateBarState, TranslatePopupState } from '../../../shared/ai/types';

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
  /** DevAI sidebar view. */
  sidebarPreloadPath: string;
  sidebarUrl: string;
  /** True for an incognito window: nothing it does is persisted (see incognito-session.ts). */
  incognito: boolean;
  privacy: WindowPrivacy;
  /** Opens a new incognito window (Ctrl+Shift+N). */
  openIncognitoWindow(): void;
  /** Called once after the window is closed and its views are released (incognito cleanup). */
  onClosed?: () => void;
  /** Workspaces (normal windows only; an incognito window has none). */
  workspaceSupport?: { service: WorkspaceService; sessions: WorkspaceSessions<Session> };
  /** DevVault glue (save prompt, key menu). */
  vault?: VaultController;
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
const CONSENT_PANEL = { width: 420, height: 318 };
const VPN_PANEL = { width: 340, height: 392 };
const TRANSLATE_PANEL = { width: 420, height: 300 };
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
  readonly sidebar: AiSidebar;
  readonly translator: PageTranslator;
  readonly incognito: boolean;
  /** Chats of a private window live here (memory only); normal windows use the database repository. */
  private readonly aiStore: ConversationStore;
  private readonly translateBars = new Map<string, TranslateBarState>();
  private readonly consentWaiters = new Map<string, (a: ConsentAnswer) => void>();
  private consentChain: Promise<unknown> = Promise.resolve();
  private consentSeq = 0;
  private popup: TranslatePopupState | null = null;
  private readonly promptQueue: PromptQueue;
  private readonly pageHost: WebContentsPageHost;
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

    // With workspaces the first session is the ACTIVE workspace's (its own partition when isolated).
    const ws = opts.workspaceSupport && !opts.incognito ? opts.workspaceSupport.service.active() : null;
    this.tabs = new TabManager(
      ws && opts.workspaceSupport ? opts.workspaceSupport.sessions.sessionFor(ws) : opts.browsingSession,
      this,
      ws ? ws.partition : opts.browsingPartition,
      opts.pagesPreloadPath,
    );
    if (ws) opts.services.engines.setOverride(ws.searchEngineId);
    this.overlay = new SuggestOverlay({
      window: this.window,
      session: opts.uiSession,
      preloadPath: opts.overlayPreloadPath,
      url: opts.overlayUrl,
      suggest: opts.services.suggest,
      navigate: (url) => this.navigateActive(url),
    });
    this.panel = new PanelOverlay({ window: this.window, session: opts.uiSession, preloadPath: opts.panelPreloadPath, url: opts.panelUrl });
    this.sidebar = new AiSidebar({ window: this.window, session: opts.uiSession, preloadPath: opts.sidebarPreloadPath, url: opts.sidebarUrl });
    this.aiStore = opts.incognito ? new MemoryConversationStore() : opts.services.repos.ai;
    const host = new WebContentsPageHost((tabId) => this.tabs.webContentsFor(tabId));
    this.pageHost = host;
    this.translator = new PageTranslator({
      host,
      svc: opts.services.translate,
      settings: opts.services.settings,
      consent: opts.services.consent,
      incognito: opts.incognito,
      workspaceId: () => (opts.incognito ? null : (opts.workspaceSupport?.service.activeId() ?? null)),
      askConsent: (p) => this.askConsent(p),
      onBar: (tabId, state) => this.setBar(tabId, state),
      onPopup: (state) => this.showTranslatePopup(state),
      openSettings: () => this.tabs.openInternal('settings', '/ai'),
    });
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
      for (const [, resolve] of this.consentWaiters) resolve('cancel');
      this.consentWaiters.clear();
      this.opts.services.ai.cancelAllFor(this.aiStore.listConversations(1000).map((c) => `${c.id}:`));
      this.translator.dispose();
      this.sidebar.destroy();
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
    this.tabs.startDiscardSweeps();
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
      this.sidebar.webContents === wc ||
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
      // After an unclean exit offer the tabs in a bar (not a blocking dialog): nothing reopens unless the user says so.
      if (!wasClean) this.recovery = { state: { kind: 'offer', tabCount: plan.tabs.length }, plan };
    }
    if (!(restore && this.tabs.restore(plan.tabs, plan.activeIndex))) this.tabs.create({ activate: true });
    // Startup = continue: tabs were restored as usual; after an unclean exit say so (approved item 17 keeps restoring).
    else if (!wasClean) this.recovery = { state: { kind: 'restored', tabCount: plan.tabs.length }, plan };
  }

  /** "DevBrowser didn't shut down correctly" bar (main window only; never in a private window). */
  private recovery: { state: RecoveryBarState; plan: { tabs: ReturnType<SessionService['load']>['tabs']; activeIndex: number } } | null = null;

  recoveryState(): RecoveryBarState | null {
    return this.recovery?.state ?? null;
  }

  recoveryAction(action: 'restore' | 'dismiss'): void {
    const r = this.recovery;
    this.recovery = null;
    if (r && action === 'restore' && r.state.kind === 'offer') {
      const pristine = this.tabs.snapshot().tabs.filter((t) => t.url === NEW_TAB_URL);
      this.tabs.restore(r.plan.tabs, r.plan.activeIndex);
      // The New Tab opened for the offer is dropped when the user never touched it.
      for (const t of pristine) if (this.tabs.snapshot().tabs.length > 1) this.tabs.close(t.id);
    }
    this.send('session:recovery', null);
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
      rightInset: this.sidebar.isOpen ? this.sidebarWidth(width ?? 0) : 0,
    });
    this.chromeView.setBounds(layout.chrome);
    this.chromeView.setVisible(layout.chromeVisible);
    if (this.sidebar.isOpen) this.sidebar.setBounds(layout.sidebar);
    this.tabs.activeView()?.setBounds(layout.content);
  }

  private sidebarWidth(windowWidth: number): number {
    return windowWidth < 900 ? 300 : 380;
  }

  /** Opens or closes the DevAI sidebar; the page view resizes beside it. */
  toggleSidebar(open?: boolean): void {
    if (this.window.isDestroyed()) return;
    const want = open ?? !this.sidebar.isOpen;
    if (want === this.sidebar.isOpen) return;
    if (want) {
      const [width, height] = this.window.getContentSize();
      const layout = computeLayout({ width: width ?? 0, height: height ?? 0, topInset: this.topInset, htmlFullscreen: false, rightInset: this.sidebarWidth(width ?? 0) });
      this.sidebar.open(layout.sidebar);
    } else {
      this.sidebar.close();
    }
    this.applyLayout();
    if (want) this.sidebar.focus();
    this.send('ai:sidebarOpen', this.sidebar.isOpen);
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
      computeLayout({ width: width ?? 0, height: height ?? 0, topInset: this.topInset, htmlFullscreen: this.htmlFullscreen, rightInset: this.sidebar.isOpen ? this.sidebarWidth(width ?? 0) : 0 }).content,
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
      this.send('translate:bar', (snapshot.activeId ? this.translateBars.get(snapshot.activeId) : undefined) ?? { kind: 'none' });
      if (snapshot.activeId) void this.translator.maybeOffer(snapshot.activeId).catch(() => undefined);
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

  // ---------- DevVPN panel (the VPN itself lives in services.vpn, independent of this window) ----------
  /** Toolbar VPN button: toggles the panel. (x, y) = bottom-right corner of the button, in window coordinates. */
  toggleVpnPanel(x: number, y: number): void {
    if (this.panel.current?.kind === 'vpn') {
      this.panel.hide();
      return;
    }
    if (this.panel.current?.kind === 'permission') return; // a prompt has priority
    this.overlay.close();
    void this.panel.show({ kind: 'vpn', vpn: this.opts.services.vpn.panelState() }, { x: x - VPN_PANEL.width, y, ...VPN_PANEL });
  }

  /** The VPN state changed: refresh the open panel and tell the toolbar. */
  refreshVpn(): void {
    const vpn = this.opts.services.vpn.panelState();
    if (this.panel.current?.kind === 'vpn') this.panel.update({ kind: 'vpn', vpn });
    this.send('vpn:state', vpn);
  }

  private handleVpnAction(action: PanelAction): void {
    const vpn = this.opts.services.vpn;
    const log = (e: unknown): void => console.error('[vpn]', e instanceof Error ? e.message : e);
    switch (action.type) {
      case 'vpn-connect':
        void vpn.connect(action.profileId).catch(log);
        break;
      case 'vpn-disconnect':
        void vpn.disconnect().catch(log);
        break;
      case 'vpn-cancel':
        vpn.cancel();
        break;
      case 'vpn-reconnect':
        void vpn.reconnect().catch(log);
        break;
      case 'vpn-open-settings':
        this.panel.hide();
        this.tabs.openInternal('settings', '/vpn');
        break;
    }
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
        if (this.panel.current?.kind === 'shield' || this.panel.current?.kind === 'vpn') this.panel.hide();
        break;
      case 'ai-consent-answer': {
        const resolve = this.consentWaiters.get(action.id);
        if (resolve) {
          this.consentWaiters.delete(action.id);
          resolve(action.answer);
        }
        break;
      }
      case 'translate-popup-close':
        this.translator.cancelPopup();
        this.popup = null;
        if (this.panel.current?.kind === 'translate') this.panel.hide();
        break;
      case 'translate-popup-copy':
        if (this.popup?.result) clipboard.writeText(this.popup.result);
        break;
      case 'vpn-connect':
      case 'vpn-disconnect':
      case 'vpn-cancel':
      case 'vpn-reconnect':
      case 'vpn-open-settings':
        this.handleVpnAction(action);
        break;
      case 'login-save':
      case 'login-never':
      case 'login-dismiss':
        void this.opts.vault?.handlePanelAction(this, action).catch((e: unknown) => console.error('[vault]', e instanceof Error ? e.message : e));
        break;
    }
  }

  // ---------- DevAI sidebar, consent, DevTranslate ----------
  /** Window-specific pieces the chat flow needs (page text via the isolated world, consent overlay, conversation store). */
  aiContext(): SendContext {
    return {
      incognito: this.incognito,
      store: this.aiStore,
      emit: (e: AiEvent) => this.sidebar.send('ai:event', e),
      readPage: async () => {
        const tabId = this.tabs.activeTabId();
        return tabId ? readPage(this.pageHost, tabId) : null;
      },
      askConsent: (p) => this.askConsent(p),
      workspaceId: this.incognito ? null : (this.opts.workspaceSupport?.service.activeId() ?? null),
    };
  }

  async aiPageInfo(): Promise<{ readable: boolean; host: string | null; selectionChars: number }> {
    const tabId = this.tabs.activeTabId();
    const info = tabId ? this.pageHost.info(tabId) : null;
    if (!tabId || !info) return { readable: false, host: null, selectionChars: 0 };
    const page = await readPage(this.pageHost, tabId, 500);
    return { readable: true, host: info.host, selectionChars: page?.selection.length ?? 0 };
  }

  /** Link clicked in an AI answer: a NEW tab through the normal navigation policy (http/https only). */
  openAiLink(url: string): void {
    if (!isAllowedPageNavigation(url)) throw new IpcHandlerError('INVALID_ARGUMENT', 'Only http and https links can be opened.');
    this.tabs.create({ url, activate: true });
  }

  /** Consent overlay: serialised (one at a time) and kept above the page until answered. */
  askConsent(p: Omit<ConsentPromptState, 'id'>): Promise<ConsentAnswer> {
    const run = async (): Promise<ConsentAnswer> => {
      if (this.window.isDestroyed()) return 'cancel';
      while (this.panel.current?.kind === 'permission' && !this.window.isDestroyed()) await new Promise((r) => setTimeout(r, 250));
      const id = `consent-${++this.consentSeq}`;
      const answer = new Promise<ConsentAnswer>((resolve) => this.consentWaiters.set(id, resolve));
      const [w] = this.window.getContentSize();
      const width = CONSENT_PANEL.width;
      this.overlay.close();
      void this.panel.show({ kind: 'ai-consent', consent: { ...p, id } }, { x: Math.max(0, Math.round(((w ?? width) - width) / 2)), y: this.topInset + 8, ...CONSENT_PANEL });
      const a = await answer;
      if (this.panel.current?.kind === 'ai-consent') this.panel.hide();
      return a;
    };
    const next = this.consentChain.then(run, run);
    this.consentChain = next.catch(() => undefined);
    return next;
  }

  private setBar(tabId: string, state: TranslateBarState): void {
    if (state.kind === 'none') this.translateBars.delete(tabId);
    else this.translateBars.set(tabId, state);
    if (tabId === this.tabs.activeTabId()) this.send('translate:bar', state);
  }

  showTranslatePopup(state: TranslatePopupState | null): void {
    if (this.window.isDestroyed()) return;
    this.popup = state;
    if (!state) {
      if (this.panel.current?.kind === 'translate') this.panel.hide();
      return;
    }
    const [w] = this.window.getContentSize();
    const width = TRANSLATE_PANEL.width;
    const bounds = { x: Math.max(0, Math.round(((w ?? width) - width) / 2)), y: this.topInset + 8, ...TRANSLATE_PANEL };
    if (this.panel.current?.kind === 'translate') this.panel.update({ kind: 'translate', translate: state });
    else if (!this.panel.current || this.panel.current.kind === 'shield') void this.panel.show({ kind: 'translate', translate: state }, bounds);
  }

  /** Context menu on selected page text. Native menu (draws above the page views). */
  pageSelectionMenu(tabId: string, selectionText: string): void {
    if (!this.pageHost.info(tabId)) return;
    const text = selectionText.trim();
    Menu.buildFromTemplate([
      { label: 'Copy', role: 'copy' },
      { type: 'separator' },
      { label: 'Translate selection', click: () => void this.translator.translateSelection(tabId, text) },
      {
        label: 'Ask DevAI about selection',
        click: () => {
          this.toggleSidebar(true);
        },
      },
    ]).popup();
  }

  pageNavigating(tabId: string): void {
    this.translator.reset(tabId);
  }

  pageLoaded(tabId: string): void {
    if (tabId !== this.tabs.activeTabId()) return;
    setTimeout(() => void this.translator.maybeOffer(tabId).catch(() => undefined), 600);
  }

  discardPolicy(): { enabled: boolean; idleMs: number } {
    const s = this.opts.services.settings;
    return { enabled: s.get('tabs.discard_enabled'), idleMs: s.get('tabs.discard_minutes') * 60_000 };
  }

  tabDestroyed(tabId: string): void {
    this.translator.reset(tabId, true);
    this.translateBars.delete(tabId);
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
      case 'toggle-ai':
        this.toggleSidebar();
        break;
      default: {
        // workspace-1 .. workspace-9: jump to the n-th workspace (Ctrl+Shift+1..9)
        const n = /^workspace-(\d)$/.exec(command);
        if (n && this.opts.workspaceSupport && !this.incognito) {
          const target = this.opts.workspaceSupport.service.list()[Number(n[1]) - 1];
          if (target) void this.switchWorkspace(target.id).catch((e: unknown) => console.error('[workspace]', e instanceof Error ? e.message : e));
        }
      }
    }
  }

  // ---------- workspaces ----------
  workspacesState(): WorkspacesState {
    const svc = this.opts.workspaceSupport?.service;
    if (!svc) return { workspaces: [], activeId: '' };
    return { workspaces: svc.list(), activeId: svc.activeId() };
  }

  emitWorkspaces(): void {
    if (this.incognito) return;
    this.send('workspaces:state', this.workspacesState());
    this.tabs.sendToInternalPages(['settings', 'newtab', 'bookmarks'], 'data:changed', 'workspaces');
  }

  private requireWorkspaces(): { service: WorkspaceService; sessions: WorkspaceSessions<Session> } {
    const w = this.opts.workspaceSupport;
    if (!w || this.incognito) throw new IpcHandlerError('FORBIDDEN', 'Workspaces are not available in a private window');
    return w;
  }

  private sessionCtx(ws: WorkspaceDto): { session: Session; partition: string } {
    return { session: this.requireWorkspaces().sessions.sessionFor(ws), partition: ws.partition };
  }

  /**
   * Switch workspace: save the current tab set, make the target active, destroy the current page views and restore
   * the target's saved set (only its active tab loads now). Isolated targets use their own partition.
   */
  async switchWorkspace(id: string): Promise<void> {
    const { service, sessions } = this.requireWorkspaces();
    const target = service.get(id);
    if (!target) throw new IpcHandlerError('NOT_FOUND', 'Workspace not found');
    if (target.id === service.activeId()) return;
    this.panel.hide();
    this.overlay.close();
    const snap = this.tabs.snapshot();
    this.opts.services.sessionWriter.saveNow(snap.tabs, snap.activeId); // writes the OUTGOING workspace's set
    service.setActive(id);
    this.opts.services.engines.setOverride(target.searchEngineId);
    const plan = this.opts.services.session.loadWorkspace(id);
    this.tabs.replaceAll({ session: sessions.sessionFor(target), partition: target.partition }, plan);
    this.tabs.refresh();
    this.emitWorkspaces();
    this.tabs.sendToInternalPages(['bookmarks', 'newtab'], 'data:changed', 'bookmarks');
  }

  /**
   * Isolation flag. Changing it for a workspace that has tabs reloads them in the new partition, so the first call
   * only reports `needsConfirmation`; existing cookies and site data are NOT copied between partitions.
   */
  async setWorkspaceIsolated(id: string, isolated: boolean, confirmed: boolean): Promise<{ needsConfirmation: boolean; openTabs: number; workspace: WorkspaceDto }> {
    const { service } = this.requireWorkspaces();
    const ws = service.get(id);
    if (!ws) throw new IpcHandlerError('NOT_FOUND', 'Workspace not found');
    if (ws.isolated === isolated) return { needsConfirmation: false, openTabs: 0, workspace: ws };
    const isActive = service.activeId() === id;
    const openTabs = isActive ? this.tabs.tabCount() : this.opts.services.session.loadWorkspace(id).tabs.length;
    if (openTabs > 0 && isActive && !confirmed) return { needsConfirmation: true, openTabs, workspace: ws };
    if (isActive) {
      const snap = this.tabs.snapshot();
      this.opts.services.sessionWriter.saveNow(snap.tabs, snap.activeId);
    }
    const updated = service.setIsolated(id, isolated);
    if (isActive) {
      const plan = this.opts.services.session.loadWorkspace(id);
      this.tabs.replaceAll(this.sessionCtx(updated), plan);
      this.tabs.refresh();
    }
    this.emitWorkspaces();
    return { needsConfirmation: false, openTabs, workspace: updated };
  }

  /** Deletes a workspace after the caller's explicit confirmation and an explicit choice for its data. */
  async deleteWorkspace(id: string, target: WorkspaceDeleteTarget): Promise<void> {
    const { service, sessions } = this.requireWorkspaces();
    const ws = service.get(id);
    if (!ws) throw new IpcHandlerError('NOT_FOUND', 'Workspace not found');
    const fallback = service.fallbackFor(id, target); // throws for the last workspace / a bad target
    if (service.activeId() === id) await this.switchWorkspace(fallback.id);
    service.delete(id, target);
    if (ws.isolated) await sessions.wipe(ws); // session APIs, never by deleting the folder while it may be in use
    this.emitWorkspaces();
    this.tabs.refresh();
    this.tabs.sendToInternalPages(['bookmarks', 'newtab'], 'data:changed', 'bookmarks');
  }

  openWorkspaceMenu(x: number, y: number): void {
    const { service } = this.requireWorkspaces();
    const state = this.workspacesState();
    const template: MenuItemConstructorOptions[] = [
      ...state.workspaces.map((w, i): MenuItemConstructorOptions => ({
        label: `${w.name}${w.isolated ? '  (isolated)' : ''}`,
        type: 'radio',
        checked: w.id === state.activeId,
        accelerator: i < 9 ? `Ctrl+Shift+${i + 1}` : undefined,
        click: () => void this.switchWorkspace(w.id).catch((e: unknown) => console.error('[workspace]', e instanceof Error ? e.message : e)),
      })),
      { type: 'separator' },
      { label: 'Manage workspaces…', click: () => this.tabs.openInternal('settings', '/workspaces') },
    ];
    void service;
    Menu.buildFromTemplate(template).popup({ x, y });
  }

  // ---------- DevVault panel ----------
  showSaveLoginPanel(state: SaveLoginPromptState): void {
    if (this.window.isDestroyed()) return;
    if (this.panel.current?.kind === 'permission') return; // a permission prompt has priority
    this.overlay.close();
    const [w] = this.window.getContentSize();
    const width = 380;
    void this.panel.show({ kind: 'save-login', login: state }, { x: Math.max(0, (w ?? width) - width - 16), y: this.topInset + 4, width, height: state.needsUnlock ? 250 : 196 });
  }

  hideSaveLoginPanel(): void {
    if (this.panel.current?.kind === 'save-login') this.panel.hide();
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
      { label: 'DevAI sidebar', accelerator: 'Ctrl+Shift+Y', click: () => this.onShortcut('toggle-ai') },
      { label: 'DevVault (passwords)', click: () => this.tabs.openInternal('vault') },
      { label: 'Settings and privacy', click: () => this.tabs.openInternal('settings', '/privacy') },
      ...(['available', 'downloaded'].includes(this.opts.services.updates.state().phase)
        ? ([{ label: this.opts.services.updates.state().phase === 'downloaded' ? 'Update ready: restart to install' : 'Update available', click: () => this.tabs.openInternal('settings', '/about') }] as MenuItemConstructorOptions[])
        : []),
      { label: 'About DevBrowser', click: () => this.tabs.openInternal('settings', '/about') },
      ...(this.opts.workspaceSupport && !this.incognito
        ? ([
            {
              label: 'Workspaces',
              submenu: [
                ...this.workspacesState().workspaces.map((w, i): MenuItemConstructorOptions => ({
                  label: w.name,
                  type: 'radio',
                  checked: w.id === this.workspacesState().activeId,
                  accelerator: i < 9 ? `Ctrl+Shift+${i + 1}` : undefined,
                  click: () => void this.switchWorkspace(w.id).catch((e: unknown) => console.error('[workspace]', e instanceof Error ? e.message : e)),
                })),
                { type: 'separator' },
                { label: 'Manage workspaces…', click: () => this.tabs.openInternal('settings', '/workspaces') },
              ],
            },
          ] as MenuItemConstructorOptions[])
        : []),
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
