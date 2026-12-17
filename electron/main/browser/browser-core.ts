import { BaseWindow, Menu, WebContentsView, dialog, nativeTheme, type MenuItemConstructorOptions } from 'electron';
import { SEARCH_ENGINES } from '../../../shared/address-bar/search-engines';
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
  uiSession: Session;
  browsingSession: Session;
  settings: SettingsStore;
  /** URL of the chrome UI (dev server in dev, devbrowser://app/ in prod). */
  uiUrl: string;
}

/**
 * Owns the BaseWindow: the chrome UI view, the active page view, layout,
 * shortcut dispatch and the native menus. One window in Part A.
 */
export class BrowserCore implements TabHost {
  readonly window: BaseWindow;
  readonly chromeView: WebContentsView;
  readonly tabs: TabManager;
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

    this.tabs = new TabManager(opts.browsingSession, this);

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
    this.window.on('closed', () => this.tabs.destroyAll());

    this.applyLayout();
  }

  async start(): Promise<void> {
    this.applyTheme();
    this.tabs.create({ activate: true });
    await this.chromeView.webContents.loadURL(this.opts.uiUrl);
    this.window.show();
  }

  // ---------- layout ----------
  private applyLayout(): void {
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
    if (on === this.htmlFullscreen) return;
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
    if (this.htmlFullscreen) return;
    this.window.setFullScreen(!this.window.isFullScreen());
  }

  private emitWindowState(): void {
    this.send('window:state', { fullscreen: this.window.isFullScreen() });
  }

  private applyTheme(): void {
    nativeTheme.themeSource = this.opts.settings.get().theme;
    this.window.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#14161c' : '#f6f7fb');
    // setTitleBarOverlay is only meaningful where the overlay exists (Windows/Linux).
    if (process.platform !== 'darwin') this.window.setTitleBarOverlay({ ...overlayColors(), height: TITLEBAR_HEIGHT });
  }

  // ---------- TabHost ----------
  attachContentView(view: WebContentsView): void {
    this.window.contentView.addChildView(view);
    const [width, height] = this.window.getContentSize();
    view.setBounds(
      computeLayout({ width: width ?? 0, height: height ?? 0, topInset: this.topInset, htmlFullscreen: this.htmlFullscreen }).content,
    );
  }

  detachContentView(view: WebContentsView): void {
    this.window.contentView.removeChildView(view);
  }

  focusChrome(): void {
    this.chromeView.webContents.focus();
  }

  emitTabs(snapshot: TabsSnapshot): void {
    this.send('tabs:state', snapshot);
  }

  emitFind(result: FindResult): void {
    this.send('find:result', result);
  }

  getSearchEngineId(): string {
    return this.opts.settings.get().searchEngineId;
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
      { label: 'Find in page', accelerator: 'Ctrl+F', click: () => this.onShortcut('find') },
      { label: 'Zoom in', accelerator: 'Ctrl++', click: () => this.onShortcut('zoom-in') },
      { label: 'Zoom out', accelerator: 'Ctrl+-', click: () => this.onShortcut('zoom-out') },
      { label: 'Reset zoom', accelerator: 'Ctrl+0', click: () => this.onShortcut('zoom-reset') },
      { label: 'Fullscreen', accelerator: 'F11', click: () => this.onShortcut('toggle-fullscreen') },
      { type: 'separator' },
      { label: 'Theme', submenu: [themeItem('Dark', 'dark'), themeItem('Light', 'light'), themeItem('System', 'system')] },
      {
        label: 'Search engine',
        submenu: SEARCH_ENGINES.map((e) => ({
          label: e.name,
          type: 'radio' as const,
          checked: current.searchEngineId === e.id,
          click: () => {
            settings.set({ searchEngineId: e.id });
            this.send('settings:changed', settings.get());
          },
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
