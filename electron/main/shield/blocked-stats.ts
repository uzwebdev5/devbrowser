import type { BlockedAggregate, ShieldRepository } from '../../../database/repositories';
import type { BlockCategory } from '../../../shared/privacy/types';

const HOUR = 3_600_000;
const FLUSH_MS = 5000;
const MAX_ENTRIES = 500;
const MAX_RETAINED_ON_FAILURE = 2000;
export const RETENTION_MS = 30 * 86_400_000;

/**
 * Collects blocked-request counters in memory and writes them in ONE transaction every 5 s (or when 500 distinct
 * rows are waiting). Rows are hourly aggregates per (page host, request host, category): the request path never
 * touches the database, and no full URL is ever stored.
 */
export class BlockedStatsRecorder {
  private readonly pending = new Map<string, BlockedAggregate>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly repo: ShieldRepository,
    private readonly now: () => number = Date.now,
    private readonly log: (msg: string) => void = () => {},
  ) {}

  get pendingRows(): number {
    return this.pending.size;
  }

  record(pageHost: string, requestHost: string, category: BlockCategory, listId: string | null): void {
    const bucketTs = Math.floor(this.now() / HOUR) * HOUR;
    const key = `${bucketTs}\u0000${pageHost}\u0000${requestHost}\u0000${category}`;
    const row = this.pending.get(key);
    if (row) row.count += 1;
    else this.pending.set(key, { bucketTs, pageHost, requestHost, category, listId, count: 1 });
    if (this.pending.size >= MAX_ENTRIES) {
      this.flush();
      return;
    }
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.flush();
      }, FLUSH_MS);
      this.timer.unref();
    }
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pending.size === 0) return;
    const rows = [...this.pending.values()];
    this.pending.clear();
    try {
      this.repo.addBlocked(rows);
    } catch (err) {
      // Keep the counters for the next attempt, but never grow without bound.
      this.log(`could not store blocked-request statistics: ${err instanceof Error ? err.message : 'error'}`);
      for (const r of rows.slice(0, MAX_RETAINED_ON_FAILURE)) {
        this.pending.set(`${r.bucketTs}\u0000${r.pageHost}\u0000${r.requestHost}\u0000${r.category}`, r);
      }
    }
  }

  prune(): number {
    try {
      return this.repo.pruneBefore(this.now() - RETENTION_MS);
    } catch {
      return 0;
    }
  }

  dispose(): void {
    this.flush();
  }
}
