import type { TabDto, TabsSnapshot } from '../../../shared/browser/types';
import { DEFAULT_ZOOM } from '../../../shared/browser/zoom';
import { NEW_TAB_URL, securityKindForUrl } from '../../../shared/address-bar/url-policy';

/**
 * Pure tab list state (no Electron). The TabManager owns one of these and
 * mirrors view lifecycle onto it; all ordering/selection rules live here so
 * they can be unit tested.
 */

export interface ClosedTabRecord {
  url: string;
  title: string;
  index: number;
  pinned: boolean;
}

export const CLOSED_TAB_STACK_LIMIT = 25;

export interface CreateTabOptions {
  url?: string;
  activate?: boolean;
  openerTabId?: string | null;
  /** Insert directly after this tab (used by duplicate / opened-from-link). */
  afterTabId?: string | null;
  pinned?: boolean;
}

export type TabPatch = Partial<Omit<TabDto, 'id'>>;

interface TabRecord extends TabDto {
  openerTabId: string | null;
  lastActiveAt: number;
}

export class TabState {
  private tabs: TabRecord[] = [];
  private activeId: string | null = null;
  private closed: ClosedTabRecord[] = [];
  private seq = 0;

  constructor(private readonly now: () => number = Date.now) {}

  private nextId(): string {
    this.seq += 1;
    return `tab-${this.seq}`;
  }

  get size(): number {
    return this.tabs.length;
  }

  get active(): string | null {
    return this.activeId;
  }

  ids(): string[] {
    return this.tabs.map((t) => t.id);
  }

  has(id: string): boolean {
    return this.tabs.some((t) => t.id === id);
  }

  get(id: string): TabDto | undefined {
    const t = this.tabs.find((x) => x.id === id);
    return t ? toDto(t) : undefined;
  }

  indexOf(id: string): number {
    return this.tabs.findIndex((t) => t.id === id);
  }

  openerOf(id: string): string | null {
    return this.tabs.find((t) => t.id === id)?.openerTabId ?? null;
  }

  private pinnedCount(): number {
    return this.tabs.filter((t) => t.pinned).length;
  }

  create(opts: CreateTabOptions = {}): string {
    const url = opts.url ?? NEW_TAB_URL;
    const pinned = opts.pinned ?? false;
    const record: TabRecord = {
      id: this.nextId(),
      url,
      title: '',
      faviconUrl: null,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      pinned,
      zoom: DEFAULT_ZOOM,
      security: securityKindForUrl(url),
      bookmarked: false,
      blocked: 0,
      shieldOn: true,
      popupsBlocked: 0,
      openerTabId: opts.openerTabId ?? null,
      lastActiveAt: this.now(),
    };

    let index = this.tabs.length;
    const afterIdx = opts.afterTabId ? this.indexOf(opts.afterTabId) : -1;
    if (afterIdx >= 0) index = afterIdx + 1;
    // Keep pinned tabs first: unpinned tabs never go before the pinned block.
    const pc = this.pinnedCount();
    if (pinned) index = Math.min(index, pc);
    else index = Math.max(index, pc);
    this.tabs.splice(index, 0, record);

    if (opts.activate !== false || this.activeId === null) this.activate(record.id);
    return record.id;
  }

  activate(id: string): boolean {
    const t = this.tabs.find((x) => x.id === id);
    if (!t) return false;
    // The tab being left was "last used" now (the discard policy measures idle time from here).
    const prev = this.activeId && this.activeId !== id ? this.tabs.find((x) => x.id === this.activeId) : undefined;
    if (prev) prev.lastActiveAt = this.now();
    this.activeId = id;
    t.lastActiveAt = this.now();
    return true;
  }

  lastActiveAtOf(id: string): number | undefined {
    return this.tabs.find((x) => x.id === id)?.lastActiveAt;
  }

  /**
   * Removes a tab. Returns the closed record (for the restore stack) and the
   * id that became active (null if none left or the active tab did not change).
   */
  close(id: string, opts: { remember?: boolean } = {}): { record: ClosedTabRecord; nextActiveId: string | null } | null {
    const index = this.indexOf(id);
    const t = this.tabs[index];
    if (!t) return null;
    const record: ClosedTabRecord = { url: t.url, title: t.title, index, pinned: t.pinned };
    const wasActive = this.activeId === id;
    this.tabs.splice(index, 1);

    if (opts.remember !== false && t.url !== NEW_TAB_URL) {
      this.closed.push(record);
      if (this.closed.length > CLOSED_TAB_STACK_LIMIT) this.closed.shift();
    }

    let nextActiveId: string | null = null;
    if (wasActive) {
      nextActiveId = this.pickNextActive(t, index);
      this.activeId = nextActiveId;
      if (nextActiveId) {
        const n = this.tabs.find((x) => x.id === nextActiveId);
        if (n) n.lastActiveAt = this.now();
      }
    }
    // Orphan the opener link of tabs opened by the closed tab.
    for (const other of this.tabs) if (other.openerTabId === id) other.openerTabId = null;
    return { record, nextActiveId };
  }

  /** Opener first, then the right neighbour, then the left neighbour. */
  private pickNextActive(closing: TabRecord, index: number): string | null {
    if (this.tabs.length === 0) return null;
    if (closing.openerTabId && this.tabs.some((t) => t.id === closing.openerTabId)) return closing.openerTabId;
    const right = this.tabs[index];
    if (right) return right.id;
    return this.tabs[this.tabs.length - 1]?.id ?? null;
  }

  canReopenClosed(): boolean {
    return this.closed.length > 0;
  }

  /** Forgets the reopen-closed-tab stack (a workspace switch must not reopen tabs of another workspace). */
  clearClosed(): void {
    this.closed = [];
  }

  popClosed(): ClosedTabRecord | undefined {
    return this.closed.pop();
  }

  /** Cycle selection: +1 next, -1 previous, wraps around. */
  neighbourOfActive(delta: 1 | -1): string | null {
    if (this.tabs.length === 0 || this.activeId === null) return null;
    const i = this.indexOf(this.activeId);
    const n = (i + delta + this.tabs.length) % this.tabs.length;
    return this.tabs[n]?.id ?? null;
  }

  /** Moves a tab; the index is clamped inside the pinned / unpinned block of the tab. */
  move(id: string, toIndex: number): boolean {
    const from = this.indexOf(id);
    const t = this.tabs[from];
    if (!t) return false;
    const pc = this.pinnedCount();
    const lo = t.pinned ? 0 : pc;
    const hi = t.pinned ? pc - 1 : this.tabs.length - 1;
    const to = Math.max(lo, Math.min(hi, toIndex));
    if (to === from) return false;
    this.tabs.splice(from, 1);
    this.tabs.splice(to, 0, t);
    return true;
  }

  setPinned(id: string, pinned: boolean): boolean {
    const from = this.indexOf(id);
    const t = this.tabs[from];
    if (!t || t.pinned === pinned) return false;
    this.tabs.splice(from, 1);
    t.pinned = pinned;
    // Pinned: end of the pinned block. Unpinned: start of the unpinned block.
    const pc = this.pinnedCount();
    this.tabs.splice(pc, 0, t);
    return true;
  }

  update(id: string, patch: TabPatch): boolean {
    const t = this.tabs.find((x) => x.id === id);
    if (!t) return false;
    let changed = false;
    for (const key of Object.keys(patch) as (keyof TabPatch)[]) {
      const value = patch[key];
      if (value === undefined) continue;
      if (t[key] !== value) {
        (t as unknown as Record<string, unknown>)[key] = value;
        changed = true;
      }
    }
    return changed;
  }

  snapshot(): TabsSnapshot {
    return { tabs: this.tabs.map(toDto), activeId: this.activeId, canReopenClosed: this.canReopenClosed() };
  }
}

function toDto(t: TabRecord): TabDto {
  return {
    id: t.id,
    url: t.url,
    title: t.title,
    faviconUrl: t.faviconUrl,
    loading: t.loading,
    canGoBack: t.canGoBack,
    canGoForward: t.canGoForward,
    pinned: t.pinned,
    zoom: t.zoom,
    security: t.security,
    bookmarked: false,
    blocked: t.blocked,
    shieldOn: t.shieldOn,
    popupsBlocked: t.popupsBlocked,
    ...(t.discarded ? { discarded: true } : {}),
  };
}
