import { WebContentsView, type BaseWindow, type Session, type WebContents } from 'electron';
import type { SidebarEventPayloads } from '../../../shared/ipc/api';
import { registerRole } from '../security/guards';
import type { Rect } from '../browser/layout';

export interface AiSidebarOptions {
  window: BaseWindow;
  session: Session;
  preloadPath: string;
  /** devbrowser://app/sidebar.html (or the dev-server equivalent). */
  url: string;
}

/**
 * The docked DevAI panel: a WebContentsView of our own UI (never web content) beside the page view. BrowserCore
 * owns the geometry (computeLayout reserves the width); this class only creates, attaches and talks to the view.
 */
export class AiSidebar {
  private view: WebContentsView | null = null;
  private attached = false;

  constructor(private readonly o: AiSidebarOptions) {}

  get webContents(): WebContents | null {
    return this.view && !this.view.webContents.isDestroyed() ? this.view.webContents : null;
  }

  get isOpen(): boolean {
    return this.attached;
  }

  private ensureView(): WebContentsView {
    if (this.view && !this.view.webContents.isDestroyed()) return this.view;
    const view = new WebContentsView({
      webPreferences: { preload: this.o.preloadPath, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, session: this.o.session },
    });
    registerRole(view.webContents, 'sidebar');
    void view.webContents.loadURL(this.o.url).catch(() => undefined);
    this.view = view;
    return view;
  }

  open(bounds: Rect): void {
    if (this.o.window.isDestroyed()) return;
    const view = this.ensureView();
    view.setBounds(bounds);
    this.o.window.contentView.addChildView(view);
    this.attached = true;
  }

  close(): void {
    if (!this.view || !this.attached) return;
    this.attached = false;
    try {
      this.o.window.contentView.removeChildView(this.view);
    } catch {
      /* window already closed */
    }
  }

  setBounds(b: Rect): void {
    if (this.attached && this.view) this.view.setBounds(b);
  }

  focus(): void {
    this.webContents?.focus();
  }

  send<E extends keyof SidebarEventPayloads>(channel: E, payload: SidebarEventPayloads[E]): void {
    this.webContents?.send(channel, payload);
  }

  destroy(): void {
    this.close();
    const wc = this.webContents;
    if (wc) wc.close();
    this.view = null;
  }
}
