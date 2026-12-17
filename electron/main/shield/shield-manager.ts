import { EMPTY_STATS, type BlockCategory, type ShieldTabStats } from '../../../shared/privacy/types';
import { hostnameOf } from '../../../shared/privacy/origin';
import type { ShieldMatcher } from './engine';
import type { BlockedStatsRecorder } from './blocked-stats';

/** What the manager needs from a webRequest `onBeforeRequest` details object. */
export interface RequestDetails {
  url: string;
  resourceType: string;
  webContentsId?: number | undefined;
  initiatorOrigin?: string | undefined;
  referrer?: string | undefined;
}

export interface ShieldSettingsView {
  globalEnabled(): boolean;
  isAllowlisted(host: string): boolean;
}

interface PageInfo {
  url: string;
  host: string | null;
}

const NOTIFY_MS = 200;

/**
 * DevShield decision core. One instance serves EVERY session (default, incognito, workspace partitions): each
 * session registers one `onBeforeRequest` listener that calls `handle`. The manager itself is Electron-free.
 *
 * Per-tab (webContents) state: the top-level page URL (learned from main-frame requests) and the blocked counters,
 * which reset when the tab navigates to a different host.
 */
export class ShieldManager {
  private readonly pages = new Map<number, PageInfo>();
  private readonly stats = new Map<number, ShieldTabStats>();
  private readonly pendingNotify = new Map<number, NodeJS.Timeout>();
  private readonly listeners = new Set<(wcId: number, stats: ShieldTabStats) => void>();

  constructor(
    readonly matcher: ShieldMatcher,
    private readonly settings: ShieldSettingsView,
    private readonly recorder: BlockedStatsRecorder,
  ) {}

  onStats(l: (wcId: number, stats: ShieldTabStats) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  tabStats(wcId: number): ShieldTabStats {
    return this.stats.get(wcId) ?? EMPTY_STATS;
  }

  pageHost(wcId: number): string | null {
    return this.pages.get(wcId)?.host ?? null;
  }

  /** Reload or explicit reset. */
  resetTab(wcId: number): void {
    if (this.stats.has(wcId)) {
      this.stats.delete(wcId);
      this.notify(wcId);
    }
  }

  forget(wcId: number): void {
    this.pages.delete(wcId);
    this.stats.delete(wcId);
    const t = this.pendingNotify.get(wcId);
    if (t) clearTimeout(t);
    this.pendingNotify.delete(wcId);
  }

  /** True if protection applies to this page host right now (global switch on and the site not allowlisted). */
  protectionActive(host: string | null): boolean {
    if (!this.settings.globalEnabled()) return false;
    return !(host && this.settings.isAllowlisted(host));
  }

  /**
   * The webRequest decision. `incognito` sessions keep per-tab counters but never write statistics rows.
   * Returns true to CANCEL the request.
   */
  handle(d: RequestDetails, opts: { incognito: boolean }): boolean {
    let requestHost: string | null;
    try {
      requestHost = hostnameOf(d.url);
    } catch {
      return false;
    }
    if (!requestHost) return false;

    const wcId = d.webContentsId;
    if (d.resourceType === 'mainFrame') {
      // Navigations are never blocked here (a blocked document would be an empty error page). They tell us which
      // site the tab is on: a different host starts a fresh counter.
      if (wcId !== undefined) {
        const prev = this.pages.get(wcId);
        this.pages.set(wcId, { url: d.url, host: requestHost });
        if (prev?.host !== requestHost) this.resetTab(wcId);
      }
      return false;
    }

    if (!this.settings.globalEnabled()) return false;
    const page = wcId !== undefined ? this.pages.get(wcId) : undefined;
    const sourceUrl = page?.url ?? (d.initiatorOrigin && d.initiatorOrigin !== 'null' ? d.initiatorOrigin : d.referrer || d.url);
    const pageHost = page?.host ?? hostnameOf(sourceUrl);
    if (pageHost && this.settings.isAllowlisted(pageHost)) return false;

    const res = this.matcher.match({ url: d.url, sourceUrl, type: d.resourceType });
    if (!res.blocked || !res.category) return false;

    if (wcId !== undefined) this.bump(wcId, res.category);
    if (!opts.incognito) this.recorder.record(pageHost ?? requestHost, requestHost, res.category, res.listId ?? null);
    return true;
  }

  private bump(wcId: number, category: BlockCategory): void {
    const cur = this.stats.get(wcId) ?? EMPTY_STATS;
    this.stats.set(wcId, {
      ads: cur.ads + (category === 'ad' ? 1 : 0),
      trackers: cur.trackers + (category === 'tracker' ? 1 : 0),
      other: cur.other + (category === 'malicious' || category === 'custom' ? 1 : 0),
      total: cur.total + 1,
    });
    this.notify(wcId);
  }

  /** Coalesces bursts: at most one notification per tab every 200 ms. */
  private notify(wcId: number): void {
    if (this.pendingNotify.has(wcId)) return;
    const t = setTimeout(() => {
      this.pendingNotify.delete(wcId);
      const s = this.tabStats(wcId);
      for (const l of this.listeners) l(wcId, s);
    }, NOTIFY_MS);
    t.unref?.();
    this.pendingNotify.set(wcId, t);
  }
}
