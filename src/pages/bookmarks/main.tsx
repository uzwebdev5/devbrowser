import { Folder, FolderPlus, Pencil, Trash2 } from 'lucide-react';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Bookmark, BookmarkFolder } from '../../../shared/data/types';
import type { ImportExportResult } from '../../../shared/ipc/api';
import { Btn, ErrorNote, PageShell, SiteTile, cleanError, hostOf, inputClass, useLoader } from '../common/ui';

const api = window.devbrowserPage.bookmarks;

function folderOptions(folders: BookmarkFolder[], parent: string | null = null, depth = 0): { id: string; label: string }[] {
  return folders
    .filter((f) => f.parentId === parent)
    .flatMap((f) => [{ id: f.id, label: `${'\u00a0\u00a0'.repeat(depth)}${f.name}` }, ...folderOptions(folders, f.id, depth + 1)]);
}

function descendants(folders: BookmarkFolder[], id: string): Set<string> {
  const out = new Set<string>([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const f of folders) {
      if (f.parentId && out.has(f.parentId) && !out.has(f.id)) {
        out.add(f.id);
        grew = true;
      }
    }
  }
  return out;
}

function Row({ b, folders, onDone, onError }: { b: Bookmark; folders: BookmarkFolder[]; onDone: () => void; onError: (m: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(b.title);
  const [url, setUrl] = useState(b.url);
  const [folderId, setFolderId] = useState<string>(b.folderId ?? '');
  const save = (): void => {
    api.update({ id: b.id, title, url, folderId: folderId || null }).then(
      () => {
        setEditing(false);
        onDone();
      },
      (e: unknown) => onError(cleanError(e)),
    );
  };
  if (editing) {
    return (
      <li className="flex flex-wrap items-center gap-2 border-b border-line bg-hover px-3 py-2 last:border-b-0" data-testid="bookmark-edit">
        <input className={`${inputClass} w-48`} value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Title" />
        <input className={`${inputClass} min-w-[200px] flex-1`} value={url} onChange={(e) => setUrl(e.target.value)} aria-label="URL" />
        <select className={inputClass} value={folderId} onChange={(e) => setFolderId(e.target.value)} aria-label="Folder">
          <option value="">(no folder)</option>
          {folderOptions(folders).map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
        <Btn onClick={save}>Save</Btn>
        <Btn onClick={() => setEditing(false)}>Cancel</Btn>
      </li>
    );
  }
  return (
    <li className="group flex items-center gap-3 border-b border-line px-3 py-2 last:border-b-0 hover:bg-hover" data-testid="bookmark-row">
      <SiteTile title={b.title} url={b.url} size={28} />
      <a href={b.url} className="min-w-0 flex-1 truncate text-fg hover:underline" title={b.url}>
        {b.title}
        <span className="ml-2 text-[12px] text-muted">{hostOf(b.url)}</span>
      </a>
      <button
        type="button"
        data-testid="bookmark-scope"
        data-scope={b.workspaceId === null ? 'all' : 'workspace'}
        title={b.workspaceId === null ? 'Shown in every workspace. Click to keep it only in this workspace' : 'Shown only in this workspace. Click to show it in every workspace'}
        className="rounded-full border border-line px-2 py-0.5 text-[11px] text-muted hover:text-fg"
        onClick={() => api.update({ id: b.id, scope: b.workspaceId === null ? 'workspace' : 'all' }).then(onDone, (e: unknown) => onError(cleanError(e)))}
      >
        {b.workspaceId === null ? 'All workspaces' : 'This workspace'}
      </button>
      <button type="button" aria-label="Edit bookmark" title="Edit" className="rounded p-1 text-muted hover:text-fg" onClick={() => setEditing(true)}>
        <Pencil size={15} />
      </button>
      <button type="button" aria-label="Delete bookmark" title="Delete" className="rounded p-1 text-muted hover:text-danger" onClick={() => api.remove(b.id).then(onDone, (e: unknown) => onError(cleanError(e)))}>
        <Trash2 size={15} />
      </button>
    </li>
  );
}

function FolderBlock({ folder, folders, bookmarks, depth, onDone, onError }: { folder: BookmarkFolder; folders: BookmarkFolder[]; bookmarks: Bookmark[]; depth: number; onDone: () => void; onError: (m: string) => void }) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(folder.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const children = folders.filter((f) => f.parentId === folder.id);
  const items = bookmarks.filter((b) => b.folderId === folder.id);
  const fail = (e: unknown): void => onError(cleanError(e));
  const cannotMoveTo = descendants(folders, folder.id);
  return (
    <div className="mb-3" style={{ marginLeft: depth * 16 }} data-testid="folder-block">
      <div className="mb-1 flex items-center gap-2">
        <Folder size={16} className="text-primary" />
        {renaming ? (
          <>
            <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} aria-label="Folder name" autoFocus />
            <Btn onClick={() => api.renameFolder(folder.id, name).then(() => { setRenaming(false); onDone(); }, fail)}>Save</Btn>
            <Btn onClick={() => setRenaming(false)}>Cancel</Btn>
          </>
        ) : (
          <>
            <h2 className="text-[14px] font-semibold" data-testid="folder-name">{folder.name}</h2>
            <button type="button" aria-label="Rename folder" title="Rename" className="rounded p-1 text-muted hover:text-fg" onClick={() => setRenaming(true)}>
              <Pencil size={14} />
            </button>
            <select
              className={`${inputClass} h-7 w-36 text-[12px]`}
              aria-label="Move folder to"
              value=""
              onChange={(e) => api.moveFolder(folder.id, e.target.value === '__root' ? null : e.target.value).then(onDone, fail)}
            >
              <option value="">Move to...</option>
              <option value="__root">(top level)</option>
              {folderOptions(folders).filter((o) => !cannotMoveTo.has(o.id)).map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
            {!confirmDelete ? (
              <button type="button" aria-label="Delete folder" title="Delete folder and its contents" className="rounded p-1 text-muted hover:text-danger" onClick={() => setConfirmDelete(true)}>
                <Trash2 size={14} />
              </button>
            ) : (
              <span className="flex items-center gap-2 text-[12px]" data-testid="folder-confirm">
                Delete this folder and everything in it?
                <Btn danger onClick={() => api.removeFolder(folder.id).then(onDone, fail)}>Delete</Btn>
                <Btn onClick={() => setConfirmDelete(false)}>Keep</Btn>
              </span>
            )}
          </>
        )}
      </div>
      {items.length > 0 && (
        <ul className="overflow-hidden rounded-xl border border-line bg-surface">
          {items.map((b) => (
            <Row key={b.id} b={b} folders={folders} onDone={onDone} onError={onError} />
          ))}
        </ul>
      )}
      {children.map((c) => (
        <FolderBlock key={c.id} folder={c} folders={folders} bookmarks={bookmarks} depth={depth + 1} onDone={onDone} onError={onError} />
      ))}
    </div>
  );
}

function Bookmarks() {
  const { data, error: loadError, reload } = useLoader(() => api.list());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Bookmark[] | null>(null);
  const [newFolder, setNewFolder] = useState('');
  const [addUrl, setAddUrl] = useState('');
  const [addScope, setAddScope] = useState<'all' | 'workspace'>('workspace');
  const [addTitle, setAddTitle] = useState('');

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setFound(null);
      return;
    }
    const t = setTimeout(() => api.search(q).then(setFound, (e: unknown) => setError(cleanError(e))), 120);
    return () => clearTimeout(t);
  }, [query, data]);

  const fail = (m: string): void => setError(m);
  const done = (): void => {
    setError(null);
    reload();
  };
  const report = (what: string, r: ImportExportResult): void => {
    if (!r.done) return;
    setNotice(
      what === 'import'
        ? `Imported ${r.bookmarks ?? 0} bookmark(s) and ${r.folders ?? 0} folder(s); skipped ${r.duplicates ?? 0} duplicate(s)${r.skipped ? ` and ${r.skipped} unsupported link(s)` : ''}.`
        : `Exported to ${r.path ?? 'file'}.`,
    );
    reload();
  };
  const run = (what: 'import' | 'export', format: 'json' | 'html'): void => {
    setNotice(null);
    (what === 'import' ? api.import(format) : api.export(format)).then(
      (r) => {
        setError(null);
        report(what, r);
      },
      (e: unknown) => setError(cleanError(e)),
    );
  };

  const folders = data?.folders ?? [];
  const bookmarks = data?.bookmarks ?? [];
  const roots = folders.filter((f) => f.parentId === null);
  const rootItems = bookmarks.filter((b) => b.folderId === null);

  return (
    <PageShell
      title="Bookmarks"
      actions={
        <span className="flex gap-2">
          <Btn onClick={() => run('import', 'json')}>Import JSON</Btn>
          <Btn onClick={() => run('import', 'html')}>Import HTML</Btn>
          <Btn onClick={() => run('export', 'json')}>Export JSON</Btn>
          <Btn onClick={() => run('export', 'html')}>Export HTML</Btn>
        </span>
      }
    >
      <ErrorNote message={error ?? loadError} />
      {notice && (
        <p role="status" className="mb-3 rounded-lg border border-ok px-3 py-2 text-[13px] text-ok" data-testid="bookmarks-notice">
          {notice}
        </p>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input className={`${inputClass} min-w-[220px] flex-1`} placeholder="Search bookmarks" aria-label="Search bookmarks" value={query} onChange={(e) => setQuery(e.target.value)} data-testid="bookmarks-search" />
        <input className={`${inputClass} w-40`} placeholder="New folder name" aria-label="New folder name" value={newFolder} onChange={(e) => setNewFolder(e.target.value)} />
        <Btn disabled={!newFolder.trim()} onClick={() => api.createFolder(newFolder).then(() => { setNewFolder(''); done(); }, (e: unknown) => fail(cleanError(e)))}>
          <FolderPlus size={14} className="mr-1 inline" />
          Add folder
        </Btn>
      </div>
      <form
        className="mb-6 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          api.add({ url: addUrl, title: addTitle, scope: addScope }).then(() => { setAddUrl(''); setAddTitle(''); done(); }, (err: unknown) => fail(cleanError(err)));
        }}
      >
        <input className={`${inputClass} min-w-[240px] flex-1`} placeholder="Add a bookmark: https://..." aria-label="Bookmark URL" value={addUrl} onChange={(e) => setAddUrl(e.target.value)} />
        <input className={`${inputClass} w-48`} placeholder="Title (optional)" aria-label="Bookmark title" value={addTitle} onChange={(e) => setAddTitle(e.target.value)} />
        <select className={inputClass} value={addScope} onChange={(e) => setAddScope(e.target.value as 'all' | 'workspace')} aria-label="Visible in" data-testid="add-scope">
          <option value="workspace">This workspace</option>
          <option value="all">All workspaces</option>
        </select>
        <Btn type="submit" disabled={!addUrl.trim()}>Add</Btn>
      </form>

      {found ? (
        <ul className="overflow-hidden rounded-xl border border-line bg-surface" data-testid="bookmarks-results">
          {found.length === 0 && <li className="px-3 py-3 text-muted">No matching bookmarks.</li>}
          {found.map((b) => (
            <Row key={b.id} b={b} folders={folders} onDone={done} onError={fail} />
          ))}
        </ul>
      ) : (
        <>
          {bookmarks.length === 0 && folders.length === 0 && data && <p className="text-muted" data-testid="bookmarks-empty">No bookmarks yet. Press Ctrl+D on a page, or import a file.</p>}
          {rootItems.length > 0 && (
            <ul className="mb-4 overflow-hidden rounded-xl border border-line bg-surface">
              {rootItems.map((b) => (
                <Row key={b.id} b={b} folders={folders} onDone={done} onError={fail} />
              ))}
            </ul>
          )}
          {roots.map((f) => (
            <FolderBlock key={f.id} folder={f} folders={folders} bookmarks={bookmarks} depth={0} onDone={done} onError={fail} />
          ))}
        </>
      )}
    </PageShell>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
createRoot(root).render(
  <StrictMode>
    <Bookmarks />
  </StrictMode>,
);
