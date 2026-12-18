import type { Db } from '../connection';
import { guard } from '../errors';
import { newId } from '../ids';
import type { SavedTab } from '../../shared/data/types';

export interface SessionRepository {
  /** Atomically replaces the `open` snapshot of a window (delete + insert in one transaction). */
  replaceOpenTabs(windowId: string, workspaceId: string, tabs: readonly SavedTab[]): void;
  loadOpenTabs(windowId: string, workspaceId?: string): SavedTab[];
}

interface Row {
  url: string;
  title: string | null;
  favicon_url: string | null;
  pinned: number;
  position: number;
  is_active: number;
  zoom_level: number;
}

export class SqliteSessionRepository implements SessionRepository {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  replaceOpenTabs(windowId: string, workspaceId: string, tabs: readonly SavedTab[]): void {
    const ts = this.now();
    guard(() =>
      this.db
        .transaction(() => {
          this.db.prepare("DELETE FROM tabs WHERE window_id = ? AND state = 'open'").run(windowId);
          const ins = this.db.prepare(
            `INSERT INTO tabs (id, window_id, workspace_id, url, title, favicon_url, pinned, position, is_active, zoom_level, state, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
          );
          for (const t of tabs) {
            ins.run(newId(ts), windowId, workspaceId, t.url, t.title, t.faviconUrl, t.pinned ? 1 : 0, t.position, t.isActive ? 1 : 0, t.zoom, ts, ts);
          }
        })
        .immediate(),
    );
  }

  loadOpenTabs(windowId: string, workspaceId?: string): SavedTab[] {
    const rows = (
      workspaceId === undefined
        ? this.db
            .prepare("SELECT url, title, favicon_url, pinned, position, is_active, zoom_level FROM tabs WHERE window_id = ? AND state = 'open' ORDER BY position")
            .all(windowId)
        : this.db
            .prepare("SELECT url, title, favicon_url, pinned, position, is_active, zoom_level FROM tabs WHERE window_id = ? AND workspace_id = ? AND state = 'open' ORDER BY position")
            .all(windowId, workspaceId)
    ) as Row[];
    return rows.map((r) => ({
      url: r.url,
      title: r.title,
      faviconUrl: r.favicon_url,
      pinned: r.pinned === 1,
      position: r.position,
      isActive: r.is_active === 1,
      // 0 is the schema default and means "unset": treat as 100%.
      zoom: r.zoom_level > 0 ? r.zoom_level : 1,
    }));
  }
}
