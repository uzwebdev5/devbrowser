import type { Db } from '../connection';
import { guard, likePattern } from '../errors';
import { newId } from '../ids';
import { HISTORY_TRANSITIONS, type HistoryAggregate, type HistoryEntry, type HistoryTransition } from '../../shared/data/types';

export interface NewVisit {
  workspaceId: string | null;
  url: string;
  host: string;
  title: string | null;
  visitedAt: number;
  transition: HistoryTransition;
}

export interface HistoryQuery {
  text?: string;
  /** Inclusive lower / exclusive upper bound, unix ms. */
  from?: number;
  to?: number;
  limit: number;
  offset?: number;
}

export interface HistoryRepository {
  insert(v: NewVisit): HistoryEntry;
  updateTitle(id: string, title: string): void;
  search(q: HistoryQuery): HistoryEntry[];
  delete(id: string): boolean;
  /** Deletes every visit of the URL. */
  deleteByUrl(url: string): number;
  clear(range?: { from?: number; to?: number }): number;
  count(): number;
  /** Distinct URLs matching `text` (substring of url or title), with visit aggregates. */
  aggregates(text: string, limit: number): HistoryAggregate[];
  recentSites(limit: number): HistoryAggregate[];
}

interface Row {
  id: string;
  url: string;
  host: string;
  title: string | null;
  visited_at: number;
  transition: string;
}

const isTransition = (t: string): t is HistoryTransition => (HISTORY_TRANSITIONS as readonly string[]).includes(t);

const map = (r: Row): HistoryEntry => ({
  id: r.id,
  url: r.url,
  host: r.host,
  title: r.title,
  visitedAt: r.visited_at,
  transition: isTransition(r.transition) ? r.transition : 'link',
});

interface ARow {
  url: string;
  host: string;
  title: string | null;
  visit_count: number;
  typed_count: number;
  last_visited_at: number;
}
const mapA = (r: ARow): HistoryAggregate => ({
  url: r.url,
  host: r.host,
  title: r.title,
  visitCount: r.visit_count,
  typedCount: r.typed_count,
  lastVisitedAt: r.last_visited_at,
});

/** Aggregate per URL; the title comes from the most recent visit that had one. */
const AGG_SELECT = `SELECT h.url AS url, h.host AS host,
    (SELECT t.title FROM history t WHERE t.url = h.url AND t.title IS NOT NULL AND t.title <> '' ORDER BY t.visited_at DESC LIMIT 1) AS title,
    COUNT(*) AS visit_count,
    SUM(CASE WHEN h.transition = 'typed' THEN 1 ELSE 0 END) AS typed_count,
    MAX(h.visited_at) AS last_visited_at
  FROM history h`;

export class SqliteHistoryRepository implements HistoryRepository {
  constructor(private readonly db: Db) {}

  insert(v: NewVisit): HistoryEntry {
    const id = newId(v.visitedAt);
    guard(() =>
      this.db
        .prepare('INSERT INTO history (id, workspace_id, url, host, title, visited_at, transition) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, v.workspaceId, v.url, v.host, v.title, v.visitedAt, v.transition),
    );
    return { id, url: v.url, host: v.host, title: v.title, visitedAt: v.visitedAt, transition: v.transition };
  }

  updateTitle(id: string, title: string): void {
    this.db.prepare('UPDATE history SET title = ? WHERE id = ?').run(title.slice(0, 1024), id);
  }

  search(q: HistoryQuery): HistoryEntry[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (q.text && q.text.trim()) {
      const p = likePattern(q.text.trim());
      where.push("(title LIKE ? ESCAPE '\\' OR url LIKE ? ESCAPE '\\')");
      args.push(p, p);
    }
    if (q.from !== undefined) {
      where.push('visited_at >= ?');
      args.push(q.from);
    }
    if (q.to !== undefined) {
      where.push('visited_at < ?');
      args.push(q.to);
    }
    const sql = `SELECT * FROM history ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY visited_at DESC, id DESC LIMIT ? OFFSET ?`;
    return (this.db.prepare(sql).all(...args, q.limit, q.offset ?? 0) as Row[]).map(map);
  }

  delete(id: string): boolean {
    return this.db.prepare('DELETE FROM history WHERE id = ?').run(id).changes > 0;
  }

  deleteByUrl(url: string): number {
    return this.db.prepare('DELETE FROM history WHERE url = ?').run(url).changes;
  }

  clear(range: { from?: number; to?: number } = {}): number {
    const where: string[] = [];
    const args: number[] = [];
    if (range.from !== undefined) {
      where.push('visited_at >= ?');
      args.push(range.from);
    }
    if (range.to !== undefined) {
      where.push('visited_at < ?');
      args.push(range.to);
    }
    return this.db.prepare(`DELETE FROM history ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`).run(...args).changes;
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS c FROM history').get() as { c: number }).c;
  }

  aggregates(text: string, limit: number): HistoryAggregate[] {
    const p = likePattern(text);
    return (
      this.db
        .prepare(`${AGG_SELECT} WHERE h.url LIKE ? ESCAPE '\\' OR h.title LIKE ? ESCAPE '\\' GROUP BY h.url ORDER BY last_visited_at DESC LIMIT ?`)
        .all(p, p, limit) as ARow[]
    ).map(mapA);
  }

  recentSites(limit: number): HistoryAggregate[] {
    return (this.db.prepare(`${AGG_SELECT} GROUP BY h.url ORDER BY last_visited_at DESC LIMIT ?`).all(limit) as ARow[]).map(mapA);
  }
}
