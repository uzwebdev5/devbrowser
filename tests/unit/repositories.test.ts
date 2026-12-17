import { beforeEach, describe, expect, it } from 'vitest';
import { openMemoryDatabase, createRepositories, type Db, type Repositories } from '../../database';
import { AppError } from '../../database/errors';
import { DEFAULT_WORKSPACE_ID } from '../../shared/data/types';

let db: Db;
let repos: Repositories;
let clock = 1_700_000_000_000;
const tick = (): number => (clock += 1000);

beforeEach(() => {
  db = openMemoryDatabase();
  clock = 1_700_000_000_000;
  repos = createRepositories(db, tick);
});

describe('SettingsRepository', () => {
  it('upserts and reads JSON values; one row per key', () => {
    expect(repos.settings.get('ui.theme')).toBeUndefined();
    repos.settings.set('ui.theme', 'light');
    repos.settings.set('ui.theme', 'dark');
    expect(repos.settings.get('ui.theme')).toBe('dark');
    expect(repos.settings.keys()).toEqual(['ui.theme']);
    repos.settings.set('newtab.speed_dial', [{ id: 'a' }]);
    expect(repos.settings.get('newtab.speed_dial')).toEqual([{ id: 'a' }]);
    repos.settings.delete('ui.theme');
    expect(repos.settings.get('ui.theme')).toBeUndefined();
  });
  it('keeps global and workspace scopes apart', () => {
    repos.settings.set('k', 1);
    repos.settings.set('k', 2, 'ws-development');
    expect(repos.settings.get('k')).toBe(1);
    expect(repos.settings.get('k', 'ws-development')).toBe(2);
  });
});

describe('SearchEngineRepository', () => {
  it('lists seeds, switches default atomically, rejects unknown ids', () => {
    expect(repos.searchEngines.list().map((e) => e.id)).toEqual(['duckduckgo', 'brave', 'google', 'bing']);
    expect(repos.searchEngines.getDefault().id).toBe('duckduckgo');
    repos.searchEngines.setDefault('brave');
    expect(repos.searchEngines.getDefault().id).toBe('brave');
    expect(repos.searchEngines.list().filter((e) => e.isDefault)).toHaveLength(1);
    expect(() => repos.searchEngines.setDefault('nope')).toThrow(AppError);
  });
});

describe('SessionRepository', () => {
  const tab = (url: string, position: number, extra = {}) => ({ url, title: url, faviconUrl: null, pinned: false, position, isActive: false, zoom: 1, ...extra });
  it('replaces the open snapshot atomically and returns tabs in order', () => {
    repos.session.replaceOpenTabs('main', DEFAULT_WORKSPACE_ID, [tab('https://a.test/', 0), tab('https://b.test/', 1, { isActive: true, pinned: true, zoom: 1.25 })]);
    repos.session.replaceOpenTabs('main', DEFAULT_WORKSPACE_ID, [tab('https://c.test/', 0, { isActive: true }), tab('https://d.test/', 1)]);
    const loaded = repos.session.loadOpenTabs('main');
    expect(loaded.map((t) => t.url)).toEqual(['https://c.test/', 'https://d.test/']);
    expect(loaded[0]?.isActive).toBe(true);
  });
  it('rolls back the whole replacement if one row is invalid (no data loss)', () => {
    repos.session.replaceOpenTabs('main', DEFAULT_WORKSPACE_ID, [tab('https://keep.test/', 0, { isActive: true })]);
    expect(() => repos.session.replaceOpenTabs('main', DEFAULT_WORKSPACE_ID, [tab('https://new.test/', 0), tab('https://bad.test/', 1, { zoom: Number.NaN, url: null as unknown as string })])).toThrow();
    expect(repos.session.loadOpenTabs('main').map((t) => t.url)).toEqual(['https://keep.test/']);
  });
  it('preserves pinned flag and zoom', () => {
    repos.session.replaceOpenTabs('main', DEFAULT_WORKSPACE_ID, [tab('https://a.test/', 0, { pinned: true, zoom: 1.5 })]);
    expect(repos.session.loadOpenTabs('main')[0]).toMatchObject({ pinned: true, zoom: 1.5 });
  });
});

describe('BookmarkRepository', () => {
  it('inserts with increasing positions, finds by url, searches title and url', () => {
    const a = repos.bookmarks.insert({ folderId: null, url: 'https://a.test/', title: 'Alpha site' });
    const b = repos.bookmarks.insert({ folderId: null, url: 'https://b.test/path', title: 'Beta' });
    expect(b.position).toBeGreaterThan(a.position);
    expect(repos.bookmarks.findByUrl('https://b.test/path')?.id).toBe(b.id);
    expect(repos.bookmarks.search('alph', 10).map((x) => x.id)).toEqual([a.id]);
    expect(repos.bookmarks.search('b.test', 10).map((x) => x.id)).toEqual([b.id]);
    expect(repos.bookmarks.search('100%', 10)).toEqual([]); // LIKE wildcards are escaped
    expect(repos.bookmarks.search('%', 10)).toEqual([]);
  });
  it('updates, moves between folders and deletes', () => {
    const f = repos.bookmarks.insertFolder(null, 'Work');
    const b = repos.bookmarks.insert({ folderId: null, url: 'https://a.test/', title: 'A' });
    const moved = repos.bookmarks.update(b.id, { folderId: f.id, title: 'A2' });
    expect(moved).toMatchObject({ folderId: f.id, title: 'A2' });
    expect(repos.bookmarks.list(f.id)).toHaveLength(1);
    repos.bookmarks.delete(b.id);
    expect(repos.bookmarks.findById(b.id)).toBeUndefined();
  });
  it('folder names are unique per parent (case-insensitive) and deleting a folder cascades', () => {
    const f = repos.bookmarks.insertFolder(null, 'Work');
    expect(() => repos.bookmarks.insertFolder(null, 'work')).toThrowError(expect.objectContaining({ code: 'CONFLICT' }));
    const child = repos.bookmarks.insertFolder(f.id, 'Work'); // same name, different parent: fine
    repos.bookmarks.insert({ folderId: child.id, url: 'https://x.test/', title: 'X' });
    repos.bookmarks.deleteFolder(f.id);
    expect(repos.bookmarks.listFolders()).toEqual([]);
    expect(repos.bookmarks.count()).toBe(0);
  });
});

describe('HistoryRepository', () => {
  const visit = (url: string, at: number, extra: Partial<{ title: string | null; transition: 'typed' | 'link' }> = {}) =>
    repos.history.insert({ workspaceId: DEFAULT_WORKSPACE_ID, url, host: new URL(url).hostname, title: extra.title ?? null, visitedAt: at, transition: extra.transition ?? 'link' });

  it('searches by text and date range, newest first, with paging', () => {
    visit('https://a.test/1', 1000, { title: 'First page' });
    visit('https://b.test/2', 2000, { title: 'Second page' });
    visit('https://a.test/3', 3000, { title: 'Third' });
    expect(repos.history.search({ limit: 10 }).map((e) => e.visitedAt)).toEqual([3000, 2000, 1000]);
    expect(repos.history.search({ text: 'page', limit: 10 }).map((e) => e.visitedAt)).toEqual([2000, 1000]);
    expect(repos.history.search({ text: 'a.test', limit: 10 })).toHaveLength(2);
    expect(repos.history.search({ from: 1500, to: 2500, limit: 10 }).map((e) => e.visitedAt)).toEqual([2000]);
    expect(repos.history.search({ limit: 1, offset: 1 }).map((e) => e.visitedAt)).toEqual([2000]);
  });
  it('deletes one visit, a whole url, a range, and everything', () => {
    const v1 = visit('https://a.test/', 1000);
    visit('https://a.test/', 2000);
    visit('https://b.test/', 3000);
    expect(repos.history.delete(v1.id)).toBe(true);
    expect(repos.history.delete(v1.id)).toBe(false);
    expect(repos.history.deleteByUrl('https://a.test/')).toBe(1);
    visit('https://c.test/', 5000);
    expect(repos.history.clear({ from: 4000 })).toBe(1);
    expect(repos.history.count()).toBe(1);
    expect(repos.history.clear()).toBe(1);
    expect(repos.history.count()).toBe(0);
  });
  it('aggregates visits per URL with typed counts and the latest title', () => {
    visit('https://a.test/', 1000, { title: 'Old title' });
    visit('https://a.test/', 2000, { title: 'New title', transition: 'typed' });
    visit('https://a.test/', 3000);
    const [agg] = repos.history.aggregates('a.test', 5);
    expect(agg).toMatchObject({ url: 'https://a.test/', visitCount: 3, typedCount: 1, lastVisitedAt: 3000, title: 'New title' });
    expect(repos.history.recentSites(5)).toHaveLength(1);
  });
});

describe('DownloadRepository', () => {
  const base = { url: 'https://a.test/f.zip', referrer: null, filename: 'f.zip', savePath: '/dl/f.zip', mimeType: 'application/zip', totalBytes: 100, receivedBytes: 0, state: 'in_progress' as const, canResume: false, error: null, etag: null, lastModified: null, startedAt: 10 };
  it('inserts, updates progress/state, lists newest first', () => {
    const d = repos.downloads.insert(base, DEFAULT_WORKSPACE_ID);
    repos.downloads.insert({ ...base, filename: 'g.zip', startedAt: 20 }, null);
    repos.downloads.update(d.id, { receivedBytes: 100, state: 'completed', completedAt: 99 });
    expect(repos.downloads.get(d.id)).toMatchObject({ receivedBytes: 100, state: 'completed', completedAt: 99 });
    expect(repos.downloads.list(10).map((x) => x.filename)).toEqual(['g.zip', 'f.zip']);
  });
  it('marks in-progress rows interrupted after a restart and clears finished ones', () => {
    const a = repos.downloads.insert(base, null);
    const b = repos.downloads.insert({ ...base, state: 'paused' }, null);
    const c = repos.downloads.insert({ ...base, state: 'completed' }, null);
    expect(repos.downloads.markStaleInterrupted()).toBe(2);
    expect(repos.downloads.get(a.id)?.state).toBe('interrupted');
    expect(repos.downloads.get(b.id)?.state).toBe('interrupted');
    expect(repos.downloads.clearFinished()).toBe(3);
    expect(repos.downloads.get(c.id)).toBeUndefined();
  });
  it('rejects invalid states at the schema level', () => {
    expect(() => repos.downloads.insert({ ...base, state: 'weird' as never }, null)).toThrow();
  });
});
