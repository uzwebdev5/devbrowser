import type { Db } from '../connection';
import { guard } from '../errors';
import { newId } from '../ids';
import { DOWNLOAD_STATES, type DownloadRecord, type DownloadState } from '../../shared/data/types';

export type NewDownload = Omit<DownloadRecord, 'id' | 'completedAt'>;
export type DownloadPatch = Partial<Pick<DownloadRecord, 'receivedBytes' | 'totalBytes' | 'state' | 'canResume' | 'error' | 'mimeType' | 'completedAt' | 'savePath' | 'filename'>>;

export interface DownloadRepository {
  insert(d: NewDownload, workspaceId: string | null): DownloadRecord;
  update(id: string, patch: DownloadPatch): void;
  get(id: string): DownloadRecord | undefined;
  list(limit: number): DownloadRecord[];
  delete(id: string): void;
  /** Removes every row that is not in progress or paused. */
  clearFinished(): number;
  /** Removes finished rows that started at or after `from` (clear-browsing-data time ranges). */
  clearFinishedSince(from: number): number;
  /** After a restart: in_progress / paused rows can no longer continue and become `interrupted`. */
  markStaleInterrupted(): number;
}

interface Row {
  id: string;
  url: string;
  referrer: string | null;
  filename: string;
  save_path: string;
  mime_type: string | null;
  total_bytes: number | null;
  received_bytes: number;
  state: string;
  can_resume: number;
  error: string | null;
  etag: string | null;
  last_modified: string | null;
  started_at: number;
  completed_at: number | null;
}

const isState = (s: string): s is DownloadState => (DOWNLOAD_STATES as readonly string[]).includes(s);

const map = (r: Row): DownloadRecord => ({
  id: r.id,
  url: r.url,
  referrer: r.referrer,
  filename: r.filename,
  savePath: r.save_path,
  mimeType: r.mime_type,
  totalBytes: r.total_bytes,
  receivedBytes: r.received_bytes,
  state: isState(r.state) ? r.state : 'failed',
  canResume: r.can_resume === 1,
  error: r.error,
  etag: r.etag,
  lastModified: r.last_modified,
  startedAt: r.started_at,
  completedAt: r.completed_at,
});

const COLUMNS: Record<keyof DownloadPatch, string> = {
  receivedBytes: 'received_bytes',
  totalBytes: 'total_bytes',
  state: 'state',
  canResume: 'can_resume',
  error: 'error',
  mimeType: 'mime_type',
  completedAt: 'completed_at',
  savePath: 'save_path',
  filename: 'filename',
};

export class SqliteDownloadRepository implements DownloadRepository {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  insert(d: NewDownload, workspaceId: string | null): DownloadRecord {
    const ts = this.now();
    const id = newId(ts);
    guard(() =>
      this.db
        .prepare(
          `INSERT INTO downloads (id, workspace_id, url, referrer, filename, save_path, mime_type, total_bytes, received_bytes, state, can_resume, error, etag, last_modified, started_at, completed_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
        )
        .run(id, workspaceId, d.url, d.referrer, d.filename, d.savePath, d.mimeType, d.totalBytes, d.receivedBytes, d.state, d.canResume ? 1 : 0, d.error, d.etag, d.lastModified, d.startedAt, ts, ts),
    );
    return { ...d, id, completedAt: null };
  }

  update(id: string, patch: DownloadPatch): void {
    const sets: string[] = [];
    const args: (string | number | null)[] = [];
    for (const key of Object.keys(patch) as (keyof DownloadPatch)[]) {
      const v = patch[key];
      if (v === undefined) continue;
      // Column names come from the fixed COLUMNS map above, never from caller input.
      sets.push(`${COLUMNS[key]} = ?`);
      args.push(typeof v === 'boolean' ? (v ? 1 : 0) : v);
    }
    if (sets.length === 0) return;
    sets.push('updated_at = ?');
    args.push(this.now());
    guard(() => this.db.prepare(`UPDATE downloads SET ${sets.join(', ')} WHERE id = ?`).run(...args, id));
  }

  get(id: string): DownloadRecord | undefined {
    const r = this.db.prepare('SELECT * FROM downloads WHERE id = ?').get(id) as Row | undefined;
    return r ? map(r) : undefined;
  }

  list(limit: number): DownloadRecord[] {
    return (this.db.prepare('SELECT * FROM downloads ORDER BY started_at DESC, id DESC LIMIT ?').all(limit) as Row[]).map(map);
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM downloads WHERE id = ?').run(id);
  }

  clearFinished(): number {
    return this.db.prepare("DELETE FROM downloads WHERE state NOT IN ('in_progress','paused')").run().changes;
  }

  clearFinishedSince(from: number): number {
    return this.db.prepare("DELETE FROM downloads WHERE state NOT IN ('in_progress','paused') AND started_at >= ?").run(from).changes;
  }

  markStaleInterrupted(): number {
    return this.db
      .prepare("UPDATE downloads SET state = 'interrupted', can_resume = 0, updated_at = ? WHERE state IN ('in_progress','paused')")
      .run(this.now()).changes;
  }
}

/**
 * Repository of an incognito window's DownloadService. There is nothing to store, and anything that tries to
 * persist is a bug: insert/update throw, so a guard failure is loud (and covered by tests) instead of silent.
 */
export class NullDownloadRepository implements DownloadRepository {
  insert(): DownloadRecord {
    throw new Error('Incognito downloads must never be persisted');
  }
  update(): void {
    throw new Error('Incognito downloads must never be persisted');
  }
  get(): DownloadRecord | undefined {
    return undefined;
  }
  list(): DownloadRecord[] {
    return [];
  }
  delete(): void {}
  clearFinished(): number {
    return 0;
  }
  clearFinishedSince(): number {
    return 0;
  }
  markStaleInterrupted(): number {
    return 0;
  }
}
