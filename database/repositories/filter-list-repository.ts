import type { Db } from '../connection';
import { AppError, guard } from '../errors';
import { newId } from '../ids';
import type { BlockCategory, FilterListStatus } from '../../shared/privacy/types';

export interface FilterListRecord {
  id: string;
  name: string;
  kind: 'builtin' | 'custom';
  category: BlockCategory;
  sourceUrl: string | null;
  enabled: boolean;
  version: string | null;
  etag: string | null;
  lastModified: string | null;
  sha256: string | null;
  ruleCount: number;
  invalidRuleCount: number;
  cachePath: string | null;
  status: FilterListStatus;
  lastError: string | null;
  lastCheckedAt: number | null;
  lastUpdatedAt: number | null;
  position: number;
}

export type FilterListPatch = Partial<
  Pick<
    FilterListRecord,
    'enabled' | 'version' | 'etag' | 'lastModified' | 'sha256' | 'ruleCount' | 'invalidRuleCount' | 'cachePath' | 'status' | 'lastError' | 'lastCheckedAt' | 'lastUpdatedAt' | 'name'
  >
>;

export interface FilterListRepository {
  list(): FilterListRecord[];
  get(id: string): FilterListRecord | undefined;
  addCustom(input: { name: string; sourceUrl: string }): FilterListRecord;
  update(id: string, patch: FilterListPatch): void;
  /** Custom lists only; builtin lists can be disabled but not deleted. */
  deleteCustom(id: string): void;
}

interface Row {
  id: string;
  name: string;
  kind: 'builtin' | 'custom';
  category: BlockCategory;
  source_url: string | null;
  enabled: number;
  version: string | null;
  etag: string | null;
  last_modified: string | null;
  sha256: string | null;
  rule_count: number;
  invalid_rule_count: number;
  cache_path: string | null;
  status: FilterListStatus;
  last_error: string | null;
  last_checked_at: number | null;
  last_updated_at: number | null;
  position: number;
}

const map = (r: Row): FilterListRecord => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  category: r.category,
  sourceUrl: r.source_url,
  enabled: r.enabled === 1,
  version: r.version,
  etag: r.etag,
  lastModified: r.last_modified,
  sha256: r.sha256,
  ruleCount: r.rule_count,
  invalidRuleCount: r.invalid_rule_count,
  cachePath: r.cache_path,
  status: r.status,
  lastError: r.last_error,
  lastCheckedAt: r.last_checked_at,
  lastUpdatedAt: r.last_updated_at,
  position: r.position,
});

const COLUMNS: Record<keyof FilterListPatch, string> = {
  enabled: 'enabled',
  version: 'version',
  etag: 'etag',
  lastModified: 'last_modified',
  sha256: 'sha256',
  ruleCount: 'rule_count',
  invalidRuleCount: 'invalid_rule_count',
  cachePath: 'cache_path',
  status: 'status',
  lastError: 'last_error',
  lastCheckedAt: 'last_checked_at',
  lastUpdatedAt: 'last_updated_at',
  name: 'name',
};

export class SqliteFilterListRepository implements FilterListRepository {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  list(): FilterListRecord[] {
    return (this.db.prepare('SELECT * FROM filter_lists ORDER BY position, created_at, id').all() as Row[]).map(map);
  }

  get(id: string): FilterListRecord | undefined {
    const r = this.db.prepare('SELECT * FROM filter_lists WHERE id = ?').get(id) as Row | undefined;
    return r ? map(r) : undefined;
  }

  addCustom(input: { name: string; sourceUrl: string }): FilterListRecord {
    const ts = this.now();
    const id = `custom-${newId(ts)}`;
    const pos = (this.db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM filter_lists').get() as { p: number }).p;
    guard(() =>
      this.db
        .prepare(
          `INSERT INTO filter_lists (id, name, kind, category, source_url, enabled, status, position, created_at, updated_at)
           VALUES (?, ?, 'custom', 'custom', ?, 1, 'pending', ?, ?, ?)`,
        )
        .run(id, input.name, input.sourceUrl, pos, ts, ts),
    );
    const rec = this.get(id);
    if (!rec) throw new AppError('DB', 'Database error');
    return rec;
  }

  update(id: string, patch: FilterListPatch): void {
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const key of Object.keys(patch) as (keyof FilterListPatch)[]) {
      const v = patch[key];
      if (v === undefined) continue;
      sets.push(`${COLUMNS[key]} = ?`);
      values.push(typeof v === 'boolean' ? (v ? 1 : 0) : v);
    }
    if (sets.length === 0) return;
    sets.push('updated_at = ?');
    values.push(this.now(), id);
    const r = guard(() => this.db.prepare(`UPDATE filter_lists SET ${sets.join(', ')} WHERE id = ?`).run(...values));
    if (r.changes === 0) throw new AppError('NOT_FOUND', 'List not found');
  }

  deleteCustom(id: string): void {
    const r = this.db.prepare("DELETE FROM filter_lists WHERE id = ? AND kind = 'custom'").run(id);
    if (r.changes === 0) throw new AppError('NOT_FOUND', 'Custom list not found');
  }
}
