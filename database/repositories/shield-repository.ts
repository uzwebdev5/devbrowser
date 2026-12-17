import type { Db } from '../connection';
import { inTransaction } from '../connection';
import { guard } from '../errors';
import { newId } from '../ids';
import type { BlockCategory } from '../../shared/privacy/types';

export interface BlockedAggregate {
  bucketTs: number;
  pageHost: string;
  requestHost: string;
  category: BlockCategory;
  listId: string | null;
  count: number;
}

export interface BlockedSummaryRow {
  category: BlockCategory;
  count: number;
}

export interface ShieldRepository {
  getGlobal(): { enabled: boolean; customRules: string };
  setGlobalEnabled(enabled: boolean): void;
  setCustomRules(rules: string): void;
  /** Hosts whose protection is off. */
  listAllowlist(): string[];
  isAllowlisted(host: string): boolean;
  /** `enabled=false` allowlists the host; `true` removes the override. */
  setSiteEnabled(host: string, enabled: boolean): void;
  /** Adds the counters to the hourly aggregate rows, in ONE transaction. */
  addBlocked(rows: readonly BlockedAggregate[]): void;
  summarySince(sinceTs: number): BlockedSummaryRow[];
  pruneBefore(ts: number): number;
  clearBlockedStats(): void;
}

export class SqliteShieldRepository implements ShieldRepository {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  getGlobal(): { enabled: boolean; customRules: string } {
    const r = this.db.prepare("SELECT enabled, custom_rules FROM shield_settings WHERE scope = 'global'").get() as
      | { enabled: number; custom_rules: string | null }
      | undefined;
    return { enabled: r ? r.enabled === 1 : true, customRules: r?.custom_rules ?? '' };
  }

  setGlobalEnabled(enabled: boolean): void {
    guard(() => this.db.prepare("UPDATE shield_settings SET enabled = ?, updated_at = ? WHERE scope = 'global'").run(enabled ? 1 : 0, this.now()));
  }

  setCustomRules(rules: string): void {
    guard(() => this.db.prepare("UPDATE shield_settings SET custom_rules = ?, updated_at = ? WHERE scope = 'global'").run(rules.length > 0 ? rules : null, this.now()));
  }

  listAllowlist(): string[] {
    return (this.db.prepare("SELECT site_host FROM shield_settings WHERE scope = 'site' AND enabled = 0 ORDER BY site_host").all() as { site_host: string }[]).map((r) => r.site_host);
  }

  isAllowlisted(host: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM shield_settings WHERE scope = 'site' AND enabled = 0 AND site_host = ? AND workspace_id IS NULL").get(host);
  }

  setSiteEnabled(host: string, enabled: boolean): void {
    const ts = this.now();
    guard(() => {
      if (enabled) {
        this.db.prepare("DELETE FROM shield_settings WHERE scope = 'site' AND site_host = ? AND workspace_id IS NULL").run(host);
      } else {
        this.db
          .prepare(
            `INSERT INTO shield_settings (id, scope, site_host, workspace_id, enabled, created_at, updated_at)
             VALUES (?, 'site', ?, NULL, 0, ?, ?)
             ON CONFLICT (scope, COALESCE(workspace_id, ''), COALESCE(site_host, '')) DO UPDATE SET enabled = 0, updated_at = excluded.updated_at`,
          )
          .run(newId(ts), host, ts, ts);
      }
    });
  }

  addBlocked(rows: readonly BlockedAggregate[]): void {
    if (rows.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT INTO blocked_requests (bucket_ts, page_host, request_host, category, filter_list_id, count)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (bucket_ts, page_host, request_host, category) DO UPDATE SET count = count + excluded.count`,
    );
    guard(() =>
      inTransaction(this.db, () => {
        for (const r of rows) stmt.run(r.bucketTs, r.pageHost, r.requestHost, r.category, r.listId, r.count);
      }),
    );
  }

  summarySince(sinceTs: number): BlockedSummaryRow[] {
    return (
      this.db.prepare('SELECT category, SUM(count) AS count FROM blocked_requests WHERE bucket_ts >= ? GROUP BY category').all(sinceTs) as BlockedSummaryRow[]
    ).map((r) => ({ category: r.category, count: Number(r.count) }));
  }

  pruneBefore(ts: number): number {
    return this.db.prepare('DELETE FROM blocked_requests WHERE bucket_ts < ?').run(ts).changes;
  }

  clearBlockedStats(): void {
    this.db.prepare('DELETE FROM blocked_requests').run();
  }
}
