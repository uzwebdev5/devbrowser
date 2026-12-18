import type { HistoryRepository } from '../../../database/repositories';
import { normalizeHistoryUrl } from '../../../shared/bookmarks/url';
import { DEFAULT_WORKSPACE_ID, type HistoryAggregate, type HistoryEntry, type HistoryTransition } from '../../../shared/data/types';
import { isIncognitoPartition } from '../../../shared/data/partition';

export interface VisitInput {
  /** Electron partition of the session the page lives in. Non-persistent partitions are incognito. */
  partition: string;
  url: string;
  title?: string | null;
  transition: HistoryTransition;
}

export interface HistorySearch {
  text?: string;
  from?: number;
  to?: number;
  limit?: number;
  offset?: number;
}

export type ClearRange = 'hour' | 'day' | 'week' | 'month' | 'all';
const RANGE_MS: Record<Exclude<ClearRange, 'all'>, number> = { hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000 };

export class HistoryService {
  private listeners = new Set<() => void>();

  constructor(
    private readonly repo: HistoryRepository,
    private readonly now: () => number = Date.now,
    /** Workspace new visits are attributed to (history stays one global list; this only keeps the FK valid). */
    private readonly workspaceId: () => string = () => DEFAULT_WORKSPACE_ID,
  ) {}

  /**
   * Records one visit. HARD GUARD: nothing is ever written for an incognito (non-persistent) partition, and only
   * http(s) pages are recorded (fragments and credentials stripped). Returns the visit id, or null if skipped.
   */
  recordVisit(v: VisitInput): string | null {
    if (isIncognitoPartition(v.partition)) return null;
    const n = normalizeHistoryUrl(v.url);
    if (!n) return null;
    const title = v.title && v.title.trim() ? v.title.trim().slice(0, 1024) : null;
    const entry = this.repo.insert({
      workspaceId: this.workspaceId(),
      url: n.url,
      host: n.host,
      title,
      visitedAt: this.now(),
      transition: v.transition,
    });
    this.emit();
    return entry.id;
  }

  /** `visitId` can only come from recordVisit, so incognito visits (no id) are never updated either. */
  updateTitle(visitId: string, title: string): void {
    const t = title.trim();
    if (!t) return;
    this.repo.updateTitle(visitId, t);
  }

  search(q: HistorySearch): { entries: HistoryEntry[]; hasMore: boolean } {
    const limit = Math.min(Math.max(q.limit ?? 100, 1), 500);
    const rows = this.repo.search({
      ...(q.text !== undefined ? { text: q.text } : {}),
      ...(q.from !== undefined ? { from: q.from } : {}),
      ...(q.to !== undefined ? { to: q.to } : {}),
      limit: limit + 1,
      offset: q.offset ?? 0,
    });
    return { entries: rows.slice(0, limit), hasMore: rows.length > limit };
  }

  delete(id: string): boolean {
    const ok = this.repo.delete(id);
    if (ok) this.emit();
    return ok;
  }

  clear(range: ClearRange): number {
    const n = range === 'all' ? this.repo.clear() : this.repo.clear({ from: this.now() - RANGE_MS[range] });
    this.emit();
    return n;
  }

  aggregates(text: string, limit: number): HistoryAggregate[] {
    return this.repo.aggregates(text, limit);
  }

  recentSites(limit: number): HistoryAggregate[] {
    return this.repo.recentSites(limit);
  }

  onChange(l: () => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}
