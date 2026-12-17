import { WebContentsView, type BaseWindow, type Session, type WebContents } from 'electron';
import type { PanelState } from '../../../shared/privacy/types';
import { registerRole } from '../security/guards';

export interface PanelBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PanelOverlayOptions {
  window: BaseWindow;
  session: Session;
  preloadPath: string;
  /** devbrowser://app/panel.html (or the dev-server equivalent). */
  url: string;
}

/**
 * One transient popup view above the page: the DevShield popup or a permission prompt (HTML in the chrome view
 * would render UNDER the native page views, so it is a view of its own, like the suggestion overlay). Holds no
 * logic: BrowserCore decides what to show; the page inside only renders `panel:state` and sends `panel:action`.
 */
export class PanelOverlay {
  private view: WebContentsView | null = null;
  private ready: Promise<void> = Promise.resolve();
  private attached = false;
  private state: PanelState | null = null;

  constructor(private readonly o: PanelOverlayOptions) {}

  get webContents(): WebContents | null {
    return this.view && !this.view.webContents.isDestroyed() ? this.view.webContents : null;
  }

  get current(): PanelState | null {
    return this.attached ? this.state : null;
  }

  private ensureView(): WebContentsView {
    if (this.view && !this.view.webContents.isDestroyed()) return this.view;
    const view = new WebContentsView({
      webPreferences: { preload: this.o.preloadPath, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, session: this.o.session },
    });
    view.setBackgroundColor('#00000000');
    registerRole(view.webContents, 'overlay');
    this.ready = view.webContents.loadURL(this.o.url).then(
      () => undefined,
      () => undefined,
    );
    this.view = view;
    return view;
  }

  async show(state: PanelState, bounds: PanelBounds): Promise<void> {
    this.state = state;
    const view = this.ensureView();
    await this.ready;
    if (view.webContents.isDestroyed() || this.o.window.isDestroyed() || this.state !== state) return;
    const [maxW, maxH] = this.o.window.getContentSize();
    const width = Math.min(bounds.width, maxW ?? bounds.width);
    const x = Math.max(0, Math.min(Math.round(bounds.x), (maxW ?? width) - width));
    const height = Math.min(bounds.height, Math.max(0, (maxH ?? bounds.height) - bounds.y));
    view.setBounds({ x, y: Math.round(bounds.y), width, height });
    // Re-adding a child re-stacks it above any tab view attached since.
    this.o.window.contentView.addChildView(view);
    this.attached = true;
    this.push();
  }

  update(state: PanelState): void {
    if (!this.attached) return;
    this.state = state;
    this.push();
  }

  private push(): void {
    this.webContents?.send('panel:state', this.state);
  }

  hide(): void {
    this.state = null;
    if (this.view && this.attached) {
      this.attached = false;
      try {
        this.o.window.contentView.removeChildView(this.view);
      } catch {
        /* window already closed */
      }
    }
  }

  destroy(): void {
    this.hide();
    if (this.view && !this.view.webContents.isDestroyed()) this.view.webContents.close();
    this.view = null;
  }
}
