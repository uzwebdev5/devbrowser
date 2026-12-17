import type { Db } from '../connection';
import { AppError, guard, likePattern } from '../errors';
import { newId } from '../ids';
import type { Bookmark, BookmarkFolder } from '../../shared/data/types';

export interface NewBookmark {
  folderId: string | null;
  url: string;
  title: string;
  faviconUrl?: string | null;
}
export interface BookmarkPatch {
  folderId?: string | null;
  url?: string;
  title?: string;
  faviconUrl?: string | null;
  position?: number;
}
export interface FolderPatch {
  name?: string;
  parentId?: string | null;
  position?: number;
}

export interface BookmarkRepository {
  insert(b: NewBookmark): Bookmark;
  update(id: string, patch: BookmarkPatch): Bookmark;
  delete(id: string): void;
  findById(id: string): Bookmark | undefined;
  findByUrl(url: string): Bookmark | undefined;
  list(folderId: string | null): Bookmark[];
  listAll(): Bookmark[];
  search(text: string, limit: number): Bookmark[];
  recent(limit: number): Bookmark[];
  count(): number;

  insertFolder(parentId: string | null, name: string): BookmarkFolder;
  updateFolder(id: string, patch: FolderPatch): BookmarkFolder;
  deleteFolder(id: string): void;
  findFolder(id: string): BookmarkFolder | undefined;
  findFolderByName(parentId: string | null, name: string): BookmarkFolder | undefined;
  listFolders(): BookmarkFolder[];
}

interface BRow {
  id: string;
  folder_id: string | null;
  url: string;
  title: string;
  favicon_url: string | null;
  position: number;
  created_at: number;
  updated_at: number;
}
interface FRow {
  id: string;
  parent_id: string | null;
  name: string;
  position: number;
  created_at: number;
  updated_at: number;
}

const mapB = (r: BRow): Bookmark => ({
  id: r.id,
  folderId: r.folder_id,
  url: r.url,
  title: r.title,
  faviconUrl: r.favicon_url,
  position: r.position,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
const mapF = (r: FRow): BookmarkFolder => ({
  id: r.id,
  parentId: r.parent_id,
  name: r.name,
  position: r.position,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/** Phase 1: bookmarks are shared across workspaces (`workspace_id` NULL). */
export class SqliteBookmarkRepository implements BookmarkRepository {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  private nextPosition(folderId: string | null): number {
    const r = this.db
      .prepare(
        `SELECT MAX(p) AS m FROM (
           SELECT position AS p FROM bookmarks WHERE folder_id IS ?
           UNION ALL SELECT position AS p FROM bookmark_folders WHERE parent_id IS ?)`,
      )
      .get(folderId, folderId) as { m: number | null };
    return (r.m ?? -1) + 1;
  }

  insert(b: NewBookmark): Bookmark {
    const ts = this.now();
    const id = newId(ts);
    guard(() =>
      this.db
        .prepare('INSERT INTO bookmarks (id, workspace_id, folder_id, url, title, favicon_url, position, created_at, updated_at) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, b.folderId, b.url, b.title, b.faviconUrl ?? null, this.nextPosition(b.folderId), ts, ts),
    );
    return this.mustFind(id);
  }

  private mustFind(id: string): Bookmark {
    const b = this.findById(id);
    if (!b) throw new AppError('NOT_FOUND', 'Bookmark not found');
    return b;
  }

  update(id: string, patch: BookmarkPatch): Bookmark {
    const cur = this.mustFind(id);
    const next = {
      folderId: patch.folderId === undefined ? cur.folderId : patch.folderId,
      url: patch.url ?? cur.url,
      title: patch.title ?? cur.title,
      faviconUrl: patch.faviconUrl === undefined ? cur.faviconUrl : patch.faviconUrl,
      position: patch.position ?? (patch.folderId !== undefined && patch.folderId !== cur.folderId ? this.nextPosition(patch.folderId) : cur.position),
    };
    guard(() =>
      this.db
        .prepare('UPDATE bookmarks SET folder_id = ?, url = ?, title = ?, favicon_url = ?, position = ?, updated_at = ? WHERE id = ?')
        .run(next.folderId, next.url, next.title, next.faviconUrl, next.position, this.now(), id),
    );
    return this.mustFind(id);
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM bookmarks WHERE id = ?').run(id);
  }

  findById(id: string): Bookmark | undefined {
    const r = this.db.prepare('SELECT * FROM bookmarks WHERE id = ?').get(id) as BRow | undefined;
    return r ? mapB(r) : undefined;
  }

  findByUrl(url: string): Bookmark | undefined {
    const r = this.db.prepare('SELECT * FROM bookmarks WHERE url = ? ORDER BY created_at LIMIT 1').get(url) as BRow | undefined;
    return r ? mapB(r) : undefined;
  }

  list(folderId: string | null): Bookmark[] {
    return (this.db.prepare('SELECT * FROM bookmarks WHERE folder_id IS ? ORDER BY position, created_at').all(folderId) as BRow[]).map(mapB);
  }

  listAll(): Bookmark[] {
    return (this.db.prepare('SELECT * FROM bookmarks ORDER BY position, created_at').all() as BRow[]).map(mapB);
  }

  search(text: string, limit: number): Bookmark[] {
    const p = likePattern(text);
    return (
      this.db
        .prepare("SELECT * FROM bookmarks WHERE title LIKE ? ESCAPE '\\' OR url LIKE ? ESCAPE '\\' ORDER BY updated_at DESC LIMIT ?")
        .all(p, p, limit) as BRow[]
    ).map(mapB);
  }

  recent(limit: number): Bookmark[] {
    return (this.db.prepare('SELECT * FROM bookmarks ORDER BY created_at DESC LIMIT ?').all(limit) as BRow[]).map(mapB);
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS c FROM bookmarks').get() as { c: number }).c;
  }

  // ---- folders ----
  insertFolder(parentId: string | null, name: string): BookmarkFolder {
    const ts = this.now();
    const id = newId(ts);
    guard(() =>
      this.db
        .prepare('INSERT INTO bookmark_folders (id, workspace_id, parent_id, name, position, created_at, updated_at) VALUES (?, NULL, ?, ?, ?, ?, ?)')
        .run(id, parentId, name, this.nextPosition(parentId), ts, ts),
    );
    return this.mustFindFolder(id);
  }

  private mustFindFolder(id: string): BookmarkFolder {
    const f = this.findFolder(id);
    if (!f) throw new AppError('NOT_FOUND', 'Folder not found');
    return f;
  }

  updateFolder(id: string, patch: FolderPatch): BookmarkFolder {
    const cur = this.mustFindFolder(id);
    const parentId = patch.parentId === undefined ? cur.parentId : patch.parentId;
    const position = patch.position ?? (parentId !== cur.parentId ? this.nextPosition(parentId) : cur.position);
    guard(() =>
      this.db
        .prepare('UPDATE bookmark_folders SET name = ?, parent_id = ?, position = ?, updated_at = ? WHERE id = ?')
        .run(patch.name ?? cur.name, parentId, position, this.now(), id),
    );
    return this.mustFindFolder(id);
  }

  /** Cascades to child folders and their bookmarks (DB foreign keys). */
  deleteFolder(id: string): void {
    this.db.prepare('DELETE FROM bookmark_folders WHERE id = ?').run(id);
  }

  findFolder(id: string): BookmarkFolder | undefined {
    const r = this.db.prepare('SELECT * FROM bookmark_folders WHERE id = ?').get(id) as FRow | undefined;
    return r ? mapF(r) : undefined;
  }

  findFolderByName(parentId: string | null, name: string): BookmarkFolder | undefined {
    const r = this.db.prepare('SELECT * FROM bookmark_folders WHERE parent_id IS ? AND name = ? COLLATE NOCASE').get(parentId, name) as FRow | undefined;
    return r ? mapF(r) : undefined;
  }

  listFolders(): BookmarkFolder[] {
    return (this.db.prepare('SELECT * FROM bookmark_folders ORDER BY position, name').all() as FRow[]).map(mapF);
  }
}
