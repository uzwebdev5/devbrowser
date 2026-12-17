import type { Db } from '../connection';
import { AppError, guard } from '../errors';

export interface SearchEngineRecord {
  id: string;
  name: string;
  keyword: string;
  /** Contains `{searchTerms}`; https only. */
  searchUrl: string;
  suggestUrl: string | null;
  isDefault: boolean;
  isBuiltin: boolean;
  position: number;
}

export interface SearchEngineRepository {
  list(): SearchEngineRecord[];
  get(id: string): SearchEngineRecord | undefined;
  getDefault(): SearchEngineRecord;
  setDefault(id: string): void;
}

interface Row {
  id: string;
  name: string;
  keyword: string;
  search_url: string;
  suggest_url: string | null;
  is_default: number;
  is_builtin: number;
  position: number;
}

const map = (r: Row): SearchEngineRecord => ({
  id: r.id,
  name: r.name,
  keyword: r.keyword,
  searchUrl: r.search_url,
  suggestUrl: r.suggest_url,
  isDefault: r.is_default === 1,
  isBuiltin: r.is_builtin === 1,
  position: r.position,
});

export class SqliteSearchEngineRepository implements SearchEngineRepository {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  list(): SearchEngineRecord[] {
    return (this.db.prepare('SELECT * FROM search_engines ORDER BY position, name').all() as Row[]).map(map);
  }

  get(id: string): SearchEngineRecord | undefined {
    const r = this.db.prepare('SELECT * FROM search_engines WHERE id = ?').get(id) as Row | undefined;
    return r ? map(r) : undefined;
  }

  getDefault(): SearchEngineRecord {
    const r = this.db.prepare('SELECT * FROM search_engines WHERE is_default = 1').get() as Row | undefined;
    if (!r) throw new AppError('NOT_FOUND', 'No default search engine');
    return map(r);
  }

  setDefault(id: string): void {
    if (!this.get(id)) throw new AppError('NOT_FOUND', 'Unknown search engine');
    const ts = this.now();
    guard(() =>
      this.db.transaction(() => {
        // The partial unique index allows exactly one default row, so clear first.
        this.db.prepare('UPDATE search_engines SET is_default = 0, updated_at = ? WHERE is_default = 1 AND id <> ?').run(ts, id);
        this.db.prepare('UPDATE search_engines SET is_default = 1, updated_at = ? WHERE id = ?').run(ts, id);
      }).immediate(),
    );
  }
}
