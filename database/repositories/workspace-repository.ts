import type { Db } from '../connection';
import { AppError, guard } from '../errors';
import { newId } from '../ids';
import { DEFAULT_PARTITION, isWorkspaceColor, isWorkspaceIcon, partitionFor, type WorkspaceDto } from '../../shared/workspaces/types';
import type { SavedTab } from '../../shared/data/types';

interface Row {
  id: string;
  name: string;
  icon: string;
  color: string;
  isolated: number;
  partition: string;
  position: number;
  is_default: number;
  search_engine_id: string | null;
}

/** A stored value that is not on the allowlist/palette (hand-edited DB) falls back to a safe default. */
const map = (r: Row): WorkspaceDto => ({
  id: r.id,
  name: r.name,
  icon: isWorkspaceIcon(r.icon) ? r.icon : 'globe',
  color: isWorkspaceColor(r.color) ? (r.color.toUpperCase() as WorkspaceDto['color']) : '#3D8BFF',
  isolated: r.isolated === 1,
  partition: r.isolated === 1 ? partitionFor(r.id, true) : DEFAULT_PARTITION,
  position: r.position,
  isDefault: r.is_default === 1,
  searchEngineId: r.search_engine_id,
});

export interface WorkspacePatch {
  name?: string;
  icon?: string;
  color?: string;
  searchEngineId?: string | null;
}

export interface WorkspaceRepository {
  list(): WorkspaceDto[];
  get(id: string): WorkspaceDto | undefined;
  create(input: { name: string; icon: string; color: string; isolated: boolean; searchEngineId?: string | null }): WorkspaceDto;
  update(id: string, patch: WorkspacePatch): WorkspaceDto;
  setIsolated(id: string, isolated: boolean): WorkspaceDto;
  /**
   * Deletes a workspace in ONE transaction. `target` null = delete its scoped bookmarks and saved tabs; otherwise
   * they move to `target`. If it was the default, the default moves to `newDefaultId`.
   */
  delete(id: string, move: { targetId: string | null; newDefaultId: string | null }): void;
  touch(id: string): void;
  loadTabs(workspaceId: string): SavedTab[];
  replaceTabs(workspaceId: string, tabs: readonly SavedTab[]): void;
  count(): number;
}

export class SqliteWorkspaceRepository implements WorkspaceRepository {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  list(): WorkspaceDto[] {
    return (this.db.prepare('SELECT * FROM workspaces ORDER BY position, created_at').all() as Row[]).map(map);
  }

  get(id: string): WorkspaceDto | undefined {
    const r = this.db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as Row | undefined;
    return r ? map(r) : undefined;
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS c FROM workspaces').get() as { c: number }).c;
  }

  create(input: { name: string; icon: string; color: string; isolated: boolean; searchEngineId?: string | null }): WorkspaceDto {
    const ts = this.now();
    const id = newId(ts);
    guard(() => {
      const pos = ((this.db.prepare('SELECT MAX(position) AS m FROM workspaces').get() as { m: number | null }).m ?? -1) + 1;
      this.db
        .prepare(
          `INSERT INTO workspaces (id, name, icon, color, isolated, partition, position, is_default, search_engine_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
        )
        .run(id, input.name, input.icon, input.color.toUpperCase(), input.isolated ? 1 : 0, partitionFor(id, input.isolated), pos, input.searchEngineId ?? null, ts, ts);
    });
    return this.must(id);
  }

  private must(id: string): WorkspaceDto {
    const w = this.get(id);
    if (!w) throw new AppError('NOT_FOUND', 'Workspace not found');
    return w;
  }

  update(id: string, patch: WorkspacePatch): WorkspaceDto {
    const cur = this.must(id);
    guard(() =>
      this.db
        .prepare('UPDATE workspaces SET name = ?, icon = ?, color = ?, search_engine_id = ?, updated_at = ? WHERE id = ?')
        .run(
          patch.name ?? cur.name,
          patch.icon ?? cur.icon,
          (patch.color ?? cur.color).toUpperCase(),
          patch.searchEngineId === undefined ? cur.searchEngineId : patch.searchEngineId,
          this.now(),
          id,
        ),
    );
    return this.must(id);
  }

  setIsolated(id: string, isolated: boolean): WorkspaceDto {
    this.must(id);
    guard(() => this.db.prepare('UPDATE workspaces SET isolated = ?, partition = ?, updated_at = ? WHERE id = ?').run(isolated ? 1 : 0, partitionFor(id, isolated), this.now(), id));
    return this.must(id);
  }

  delete(id: string, move: { targetId: string | null; newDefaultId: string | null }): void {
    guard(() =>
      this.db
        .transaction(() => {
          const cur = this.must(id);
          if (this.count() <= 1) throw new AppError('INVALID', 'The last workspace cannot be deleted');
          if (move.targetId !== null) {
            if (move.targetId === id || !this.get(move.targetId)) throw new AppError('INVALID', 'Choose another workspace to move the data to');
            this.db.prepare('UPDATE bookmarks SET workspace_id = ? WHERE workspace_id = ?').run(move.targetId, id);
            this.db.prepare('UPDATE workspace_tabs SET workspace_id = ?, position = position + 1000 WHERE workspace_id = ?').run(move.targetId, id);
            this.renumberTabs(move.targetId);
          }
          // History, downloads and the crash-recovery snapshot are never silently dropped by a workspace delete:
          // history/downloads rows are re-homed to the target (or the new default), the `tabs` snapshot cascades.
          const rehome = move.targetId ?? move.newDefaultId;
          if (rehome) {
            this.db.prepare('UPDATE history SET workspace_id = ? WHERE workspace_id = ?').run(rehome, id);
          }
          if (cur.isDefault) {
            if (!move.newDefaultId) throw new AppError('INVALID', 'A new default workspace is required');
            this.db.prepare('UPDATE workspaces SET is_default = 0 WHERE id = ?').run(id);
            this.db.prepare('UPDATE workspaces SET is_default = 1 WHERE id = ?').run(move.newDefaultId);
          }
          this.db.prepare('DELETE FROM workspaces WHERE id = ?').run(id); // cascades the rest (bookmarks/tabs scoped to it)
        })
        .immediate(),
    );
  }

  private renumberTabs(workspaceId: string): void {
    const rows = this.db.prepare('SELECT id FROM workspace_tabs WHERE workspace_id = ? ORDER BY position, created_at').all(workspaceId) as { id: string }[];
    const up = this.db.prepare('UPDATE workspace_tabs SET position = ? WHERE id = ?');
    rows.forEach((r, i) => up.run(i, r.id));
  }

  touch(id: string): void {
    this.db.prepare('UPDATE workspaces SET last_active_at = ? WHERE id = ?').run(this.now(), id);
  }

  loadTabs(workspaceId: string): SavedTab[] {
    const rows = this.db
      .prepare('SELECT url, title, favicon_url, pinned, position, is_active, zoom_level FROM workspace_tabs WHERE workspace_id = ? ORDER BY position')
      .all(workspaceId) as { url: string; title: string | null; favicon_url: string | null; pinned: number; position: number; is_active: number; zoom_level: number }[];
    return rows.map((r) => ({
      url: r.url,
      title: r.title,
      faviconUrl: r.favicon_url,
      pinned: r.pinned === 1,
      position: r.position,
      isActive: r.is_active === 1,
      zoom: r.zoom_level > 0 ? r.zoom_level : 1,
    }));
  }

  replaceTabs(workspaceId: string, tabs: readonly SavedTab[]): void {
    const ts = this.now();
    guard(() =>
      this.db
        .transaction(() => {
          this.db.prepare('DELETE FROM workspace_tabs WHERE workspace_id = ?').run(workspaceId);
          const ins = this.db.prepare(
            'INSERT INTO workspace_tabs (id, workspace_id, url, title, favicon_url, pinned, position, is_active, zoom_level, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          );
          for (const t of tabs) ins.run(newId(ts), workspaceId, t.url, t.title, t.faviconUrl, t.pinned ? 1 : 0, t.position, t.isActive ? 1 : 0, t.zoom, ts);
        })
        .immediate(),
    );
  }
}
