import { WebContentsView, type BaseWindow, type Session, type WebContents } from 'electron';
import type { Suggestion } from '../../../shared/address-bar/suggestions';
import type { SuggestState } from '../../../shared/ipc/api';
import { registerRole } from '../security/guards';
import type { SuggestService } from './suggest-service';

export const SUGGEST_ROW_HEIGHT = 36;
const PADDING = 8;

export interface SuggestOverlayOptions {
  window: BaseWindow;
  session: Session;
  preloadPath: string;
  /** devbrowser://app/overlay.html (or the dev-server equivalent). */
  url: string;
  suggest: SuggestService;
  /** Navigates the active tab to a chosen suggestion. */
  navigate(url: string): void;
}

/**
 * Address-bar suggestion popup. HTML in the chrome view would render UNDER the native page views, so the list is
 * its own WebContentsView stacked above everything (ARCHITECTURE.md section 2). The text field stays in the
 * chrome view and keeps keyboard focus: Up/Down/Enter/Escape are handled there and forwarded through
 * `move` / `accept` / `close`; mouse clicks arrive from the overlay through `choose`.
 */
export class SuggestOverlay {
  private view: WebContentsView | null = null;
  private ready: Promise<void> = Promise.resolve();
  private attached = false;
  private items: Suggestion[] = [];
  private selected = -1;
  private typed = '';

  constructor(private readonly o: SuggestOverlayOptions) {
    o.window.on('resize', () => this.close());
  }

  get webContents(): WebContents | null {
    return this.view && !this.view.webContents.isDestroyed() ? this.view.webContents : null;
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

  async query(text: string, anchor: { x: number; y: number; width: number }): Promise<void> {
    this.typed = text;
    this.items = this.o.suggest.suggest(text);
    this.selected = -1;
    if (this.items.length === 0) {
      this.close();
      return;
    }
    const view = this.ensureView();
    await this.ready;
    if (view.webContents.isDestroyed() || this.o.window.isDestroyed() || this.items.length === 0) return;
    const [maxW, maxH] = this.o.window.getContentSize();
    const height = Math.min(this.items.length * SUGGEST_ROW_HEIGHT + PADDING, Math.max(0, (maxH ?? 0) - anchor.y));
    view.setBounds({ x: Math.round(anchor.x), y: Math.round(anchor.y), width: Math.min(Math.round(anchor.width), maxW ?? anchor.width), height });
    // Adding an existing child again re-stacks it on top (above any tab view attached since).
    this.o.window.contentView.addChildView(view);
    this.attached = true;
    this.push();
  }

  private push(): void {
    const wc = this.webContents;
    if (!wc) return;
    const state: SuggestState = { items: this.items, selected: this.selected };
    wc.send('suggest:state', state);
  }

  /** Arrow keys: -1 (typed text) -> 0 -> ... -> n-1 -> -1. Returns the text the address bar should show. */
  move(delta: 1 | -1): { fill: string | null } {
    if (!this.attached || this.items.length === 0) return { fill: null };
    const n = this.items.length;
    let next = this.selected + delta;
    if (next >= n) next = -1;
    if (next < -1) next = n - 1;
    this.selected = next;
    this.push();
    if (next === -1) return { fill: this.typed };
    const item = this.items[next];
    // The first row stands for the typed text itself (open / search): keep what the user typed.
    return { fill: item && item.source !== 'search' && item.source !== 'url' ? item.url : this.typed };
  }

  /** Enter: navigate to the highlighted row, if any. */
  accept(): { handled: boolean } {
    const item = this.attached && this.selected >= 0 ? this.items[this.selected] : undefined;
    if (!item) return { handled: false };
    this.close();
    this.o.navigate(item.url);
    return { handled: true };
  }

  choose(index: number): void {
    const item = this.items[index];
    this.close();
    if (item) this.o.navigate(item.url);
  }

  close(): void {
    this.items = [];
    this.selected = -1;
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
    this.close();
    if (this.view && !this.view.webContents.isDestroyed()) this.view.webContents.close();
    this.view = null;
  }
}
