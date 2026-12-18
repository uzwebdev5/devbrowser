import type { BookmarkRepository } from '../../../database/repositories';
import { AppError } from '../../../database/errors';
import { normalizeBookmarkUrl } from '../../../shared/bookmarks/url';
import { countBookmarks, type TreeFolder, type TreeNode } from '../../../shared/bookmarks/formats';
import type { Bookmark, BookmarkFolder } from '../../../shared/data/types';

export type Tx = <T>(fn: () => T) => T;

export interface ImportSummary {
  bookmarks: number;
  folders: number;
  duplicates: number;
}

export class BookmarkService {
  private listeners = new Set<() => void>();

  constructor(
    private readonly repo: BookmarkRepository,
    private readonly tx: Tx,
    /** Active workspace id (null = no workspace concept, e.g. tests: everything is global). */
    private readonly activeWorkspace: () => string | null = () => null,
  ) {}

  private scopeId(scope: 'all' | 'workspace' | undefined): string | null {
    return (scope ?? 'workspace') === 'all' ? null : this.activeWorkspace();
  }

  list(): { folders: BookmarkFolder[]; bookmarks: Bookmark[] } {
    return { folders: this.repo.listFolders(), bookmarks: this.repo.listAll() };
  }

  search(text: string, limit = 100): Bookmark[] {
    const t = text.trim();
    return t ? this.repo.search(t, limit) : [];
  }

  recent(limit: number): Bookmark[] {
    return this.repo.recent(limit);
  }

  findByUrl(url: string): Bookmark | undefined {
    const n = normalizeBookmarkUrl(url);
    return n ? this.repo.findByUrl(n) : undefined;
  }

  isBookmarked(url: string): boolean {
    return this.findByUrl(url) !== undefined;
  }

  /** `scope` 'workspace' (default) = only the active workspace sees it; 'all' = every workspace. */
  add(input: { url: string; title?: string; folderId?: string | null; scope?: 'all' | 'workspace' }): Bookmark {
    const url = normalizeBookmarkUrl(input.url);
    if (!url) throw new AppError('INVALID', 'Only http(s) pages can be bookmarked');
    const folderId = input.folderId ?? null;
    if (folderId !== null && !this.repo.findFolder(folderId)) throw new AppError('NOT_FOUND', 'Folder not found');
    const b = this.repo.insert({ folderId, url, title: cleanTitle(input.title, url), workspaceId: this.scopeId(input.scope) });
    this.emit();
    return b;
  }

  /** Ctrl+D / star: bookmark the page, or remove every bookmark of this URL if it is already bookmarked. */
  toggle(url: string, title: string): { bookmarked: boolean; bookmark?: Bookmark } {
    const n = normalizeBookmarkUrl(url);
    if (!n) throw new AppError('INVALID', 'Only http(s) pages can be bookmarked');
    const existing = this.repo.findByUrl(n);
    if (existing) {
      this.tx(() => {
        let cur: Bookmark | undefined = existing;
        while (cur) {
          this.repo.delete(cur.id);
          cur = this.repo.findByUrl(n);
        }
      });
      this.emit();
      return { bookmarked: false };
    }
    return { bookmarked: true, bookmark: this.add({ url: n, title }) };
  }

  update(id: string, patch: { title?: string; url?: string; folderId?: string | null; scope?: 'all' | 'workspace' }): Bookmark {
    const next: { title?: string; url?: string; folderId?: string | null; workspaceId?: string | null } = {};
    if (patch.scope !== undefined) next.workspaceId = this.scopeId(patch.scope);
    if (patch.title !== undefined) next.title = cleanTitle(patch.title, patch.url ?? this.repo.findById(id)?.url ?? '');
    if (patch.url !== undefined) {
      const url = normalizeBookmarkUrl(patch.url);
      if (!url) throw new AppError('INVALID', 'Invalid URL');
      next.url = url;
    }
    if (patch.folderId !== undefined) {
      if (patch.folderId !== null && !this.repo.findFolder(patch.folderId)) throw new AppError('NOT_FOUND', 'Folder not found');
      next.folderId = patch.folderId;
    }
    const b = this.repo.update(id, next);
    this.emit();
    return b;
  }

  remove(id: string): void {
    this.repo.delete(id);
    this.emit();
  }

  // ---- folders ----
  createFolder(name: string, parentId: string | null = null): BookmarkFolder {
    const n = cleanFolderName(name);
    if (parentId !== null && !this.repo.findFolder(parentId)) throw new AppError('NOT_FOUND', 'Parent folder not found');
    const f = this.repo.insertFolder(parentId, n);
    this.emit();
    return f;
  }

  renameFolder(id: string, name: string): BookmarkFolder {
    const f = this.repo.updateFolder(id, { name: cleanFolderName(name) });
    this.emit();
    return f;
  }

  /** Cycle prevention lives here, not in the DB (DATABASE.md 2.5). */
  moveFolder(id: string, parentId: string | null): BookmarkFolder {
    if (parentId !== null) {
      if (!this.repo.findFolder(parentId)) throw new AppError('NOT_FOUND', 'Parent folder not found');
      const all = new Map(this.repo.listFolders().map((f) => [f.id, f]));
      for (let cur: string | null = parentId, hops = 0; cur !== null; hops++) {
        if (cur === id || hops > 1000) throw new AppError('INVALID', 'A folder cannot be moved into itself');
        cur = all.get(cur)?.parentId ?? null;
      }
    }
    const f = this.repo.updateFolder(id, { parentId });
    this.emit();
    return f;
  }

  /** Deletes the folder with all contents (DB cascade). Callers must have confirmed with the user. */
  removeFolder(id: string): void {
    this.repo.deleteFolder(id);
    this.emit();
  }

  // ---- import / export ----
  exportTree(): TreeNode[] {
    const folders = this.repo.listFolders();
    const bookmarks = this.repo.listAll();
    const build = (parentId: string | null): TreeNode[] => {
      const items: { pos: number; node: TreeNode }[] = [];
      for (const f of folders) {
        if (f.parentId === parentId) items.push({ pos: f.position, node: { type: 'folder', name: f.name, children: build(f.id) } });
      }
      for (const b of bookmarks) {
        if (b.folderId === parentId) items.push({ pos: b.position, node: { type: 'bookmark', title: b.title, url: b.url, addedAt: b.createdAt } });
      }
      return items.sort((a, b) => a.pos - b.pos).map((i) => i.node);
    };
    return build(null);
  }

  /**
   * Imports an interchange tree in ONE transaction (all or nothing). Same-named folders merge; a URL already
   * present in the target folder is skipped. Invalid URLs are ignored.
   */
  importTree(nodes: readonly TreeNode[], targetFolderId: string | null = null): ImportSummary {
    const summary: ImportSummary = { bookmarks: 0, folders: 0, duplicates: 0 };
    this.tx(() => {
      const walk = (list: readonly TreeNode[], parentId: string | null): void => {
        for (const n of list) {
          if (n.type === 'folder') {
            const name = cleanFolderName(n.name);
            let f = this.repo.findFolderByName(parentId, name);
            if (!f) {
              f = this.repo.insertFolder(parentId, name);
              summary.folders += 1;
            }
            walk(n.children, f.id);
          } else {
            const url = normalizeBookmarkUrl(n.url);
            if (!url) continue;
            if (this.repo.list(parentId).some((b) => b.url === url)) {
              summary.duplicates += 1;
              continue;
            }
            this.repo.insert({ folderId: parentId, url, title: cleanTitle(n.title, url) });
            summary.bookmarks += 1;
          }
        }
      };
      walk(nodes, targetFolderId);
    });
    this.emit();
    return summary;
  }

  onChange(l: () => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}

function cleanTitle(title: string | undefined, fallback: string): string {
  const t = (title ?? '').replace(/\s+/g, ' ').trim().slice(0, 1024);
  return t || fallback.slice(0, 1024);
}

function cleanFolderName(name: string): string {
  const n = name.replace(/\s+/g, ' ').trim().slice(0, 256);
  if (!n) throw new AppError('INVALID', 'Folder name is required');
  return n;
}

export type { TreeFolder, TreeNode };
export { countBookmarks };
