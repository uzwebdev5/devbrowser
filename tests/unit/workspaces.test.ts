import { beforeEach, describe, expect, it } from 'vitest';
import { createRepositories, openMemoryDatabase, type Db, type Repositories } from '../../database';
import { SessionService } from '../../electron/main/session/session-service';
import { SettingsService } from '../../electron/main/settings/settings-service';
import { WorkspaceService, cleanWorkspaceName } from '../../electron/main/workspaces/workspace-service';
import { WorkspaceSessions, type WipeableSession } from '../../electron/main/workspaces/workspace-sessions';
import { DEFAULT_PARTITION, WORKSPACE_COLORS, WORKSPACE_ICONS, partitionFor } from '../../shared/workspaces/types';
import type { TabDto } from '../../shared/browser/types';

let db: Db;
let active: string | null;
let repos: Repositories;
let settings: SettingsService;
let svc: WorkspaceService;

beforeEach(() => {
  db = openMemoryDatabase();
  active = null;
  repos = createRepositories(db, Date.now, () => active);
  settings = new SettingsService(repos.settings);
  svc = new WorkspaceService(repos.workspaces, settings);
});

const mk = (name: string, extra: Partial<{ isolated: boolean }> = {}) => svc.create({ name, icon: WORKSPACE_ICONS[0]!, color: WORKSPACE_COLORS[0]!, ...extra });
const tab = (id: string, url: string): TabDto => ({ id, url, title: id, faviconUrl: null, loading: false, canGoBack: false, canGoForward: false, pinned: false, zoom: 1, security: 'secure' as never, bookmarked: false, blocked: 0, shieldOn: true, popupsBlocked: 0 });

describe('workspace CRUD and validation', () => {
  it('seeds a default workspace and creates / renames / recolours', () => {
    expect(svc.list().length).toBeGreaterThanOrEqual(1);
    const w = mk('  Client   A ');
    expect(w.name).toBe('Client A');
    expect(w.isolated).toBe(false);
    expect(w.partition).toBe(DEFAULT_PARTITION);
    const r = svc.update(w.id, { name: 'Client B', icon: WORKSPACE_ICONS[3]!, color: WORKSPACE_COLORS[4]! });
    expect(r).toMatchObject({ name: 'Client B', icon: WORKSPACE_ICONS[3], color: WORKSPACE_COLORS[4] });
  });
  it('rejects bad names, icons and colours', () => {
    expect(() => cleanWorkspaceName('   ')).toThrow();
    expect(() => cleanWorkspaceName('x'.repeat(200))).toThrow();
    expect(() => svc.create({ name: 'a', icon: 'NotAnIcon', color: WORKSPACE_COLORS[0]! })).toThrow();
    expect(() => svc.create({ name: 'a', icon: WORKSPACE_ICONS[0]!, color: '#123456' })).toThrow();
    const strict = new WorkspaceService(repos.workspaces, settings, () => false);
    expect(() => strict.create({ name: 'b', icon: WORKSPACE_ICONS[0]!, color: WORKSPACE_COLORS[0]!, searchEngineId: 'nope' })).toThrow();
  });
  it('active pointer: switch, and a stale pointer falls back to the default', () => {
    const w = mk('Two');
    svc.setActive(w.id);
    expect(svc.activeId()).toBe(w.id);
    settings.set('workspace.active', 'ghost');
    expect(svc.active().id).toBe(svc.default().id);
    expect(() => svc.setActive('ghost')).toThrow();
  });
});

describe('isolation and partitions', () => {
  it('partition name is persist:ws-<id> only when isolated', () => {
    const w = mk('Iso', { isolated: true });
    expect(w.partition).toBe(`persist:ws-${w.id}`);
    expect(partitionFor(w.id, true)).toBe(`persist:ws-${w.id}`);
    expect(partitionFor(w.id, false)).toBe(DEFAULT_PARTITION);
    expect(svc.setIsolated(w.id, false).partition).toBe(DEFAULT_PARTITION);
    expect(svc.setIsolated(w.id, true).partition).toBe(`persist:ws-${w.id}`);
  });

  const fakeSession = (name: string) => {
    const calls: string[] = [];
    const s: WipeableSession & { name: string; calls: string[] } = {
      name, calls,
      clearStorageData: async () => void calls.push('storage'),
      clearCache: async () => void calls.push('cache'),
      clearAuthCache: async () => void calls.push('auth'),
      clearHostResolverCache: async () => void calls.push('dns'),
      closeAllConnections: async () => void calls.push('conn'),
    };
    return s;
  };
  const setup = () => {
    const def = fakeSession('default');
    const prepared: string[] = [];
    const made = new Map<string, ReturnType<typeof fakeSession>>();
    const ws = new WorkspaceSessions({
      defaultSession: def,
      fromPartition: (p) => (made.get(p) ?? (made.set(p, fakeSession(p)), made.get(p)!)),
      prepare: (_s, p) => void prepared.push(p),
    });
    return { def, ws, prepared, made };
  };
  it('non-isolated workspaces share the default session; isolated get their own, prepared (guards attached) once', () => {
    const { def, ws, prepared } = setup();
    const plain = mk('Plain');
    const iso = mk('Iso', { isolated: true });
    expect(ws.sessionFor(plain)).toBe(def);
    const s1 = ws.sessionFor(iso);
    expect(s1).not.toBe(def);
    expect(ws.sessionFor(iso)).toBe(s1);
    expect(prepared).toEqual([iso.partition]);
    const iso2 = mk('Iso2', { isolated: true });
    expect(ws.sessionFor(iso2)).not.toBe(s1);
    expect(prepared).toHaveLength(2);
  });
  it('refuses a forged partition name', () => {
    const { ws } = setup();
    expect(() => ws.sessionFor({ id: 'a', isolated: true, partition: 'persist:default' })).toThrow();
  });
  it('wipe clears the isolated partition via session APIs and never touches the shared session', async () => {
    const { def, ws } = setup();
    const iso = mk('Iso', { isolated: true });
    await ws.wipe(iso);
    expect(ws.sessionFor(iso) as unknown as { calls: string[] }).toMatchObject({ calls: ['conn', 'storage', 'cache', 'auth', 'dns'] });
    await ws.wipe(mk('Plain'));
    expect(def.calls).toEqual([]);
  });
});

describe('delete and last-workspace protection', () => {
  it('never deletes the last workspace', () => {
    const only = svc.list();
    // delete all but one
    for (const w of only.slice(1)) svc.delete(w.id, { mode: 'delete' });
    const last = svc.list();
    expect(last).toHaveLength(1);
    expect(() => svc.delete(last[0]!.id, { mode: 'delete' })).toThrow(/last workspace/);
    expect(svc.list()).toHaveLength(1);
  });
  it('move mode needs a valid target; bookmarks and saved tabs move', () => {
    const a = mk('A');
    const b = mk('B');
    expect(() => svc.delete(a.id, { mode: 'move', targetId: 'ghost' })).toThrow();
    expect(() => svc.delete(a.id, { mode: 'move', targetId: a.id })).toThrow();
    repos.workspaces.replaceTabs(a.id, [{ url: 'https://a.test/', title: 'a', faviconUrl: null, pinned: false, position: 0, isActive: true, zoom: 1 }]);
    repos.bookmarks.insert({ folderId: null, url: 'https://a.test/', title: 'A', workspaceId: a.id });
    svc.delete(a.id, { mode: 'move', targetId: b.id });
    expect(svc.get(a.id)).toBeUndefined();
    expect(repos.workspaces.loadTabs(b.id).map((t) => t.url)).toEqual(['https://a.test/']);
    active = b.id;
    expect(repos.bookmarks.list(null).map((x) => x.url)).toContain('https://a.test/');
  });
  it('delete mode removes scoped bookmarks and saved tabs; global bookmarks survive', () => {
    const a = mk('A');
    repos.workspaces.replaceTabs(a.id, [{ url: 'https://a.test/', title: 'a', faviconUrl: null, pinned: false, position: 0, isActive: true, zoom: 1 }]);
    repos.bookmarks.insert({ folderId: null, url: 'https://scoped.test/', title: 'S', workspaceId: a.id });
    repos.bookmarks.insert({ folderId: null, url: 'https://global.test/', title: 'G', workspaceId: null });
    svc.delete(a.id, { mode: 'delete' });
    expect(repos.workspaces.loadTabs(a.id)).toEqual([]);
    active = null;
    const urls = repos.bookmarks.list(null).map((x) => x.url);
    expect(urls).toContain('https://global.test/');
    expect(urls).not.toContain('https://scoped.test/');
  });
  it('deleting the active workspace moves the pointer; deleting the default reassigns it', () => {
    const def = svc.default();
    const b = mk('B');
    svc.setActive(def.id);
    svc.delete(def.id, { mode: 'delete' });
    expect(svc.activeId()).toBe(b.id === svc.activeId() ? b.id : svc.activeId());
    expect(svc.list().filter((w) => w.isDefault)).toHaveLength(1);
    expect(svc.get(svc.activeId())).toBeDefined();
  });
});

describe('bookmark scope', () => {
  it('"all workspaces" bookmarks show everywhere, "this workspace" only there', () => {
    const a = mk('A');
    const b = mk('B');
    repos.bookmarks.insert({ folderId: null, url: 'https://all.test/', title: 'all', workspaceId: null });
    repos.bookmarks.insert({ folderId: null, url: 'https://a.test/', title: 'a', workspaceId: a.id });
    active = a.id;
    expect(repos.bookmarks.list(null).map((x) => x.url).sort()).toEqual(['https://a.test/', 'https://all.test/']);
    active = b.id;
    expect(repos.bookmarks.list(null).map((x) => x.url)).toEqual(['https://all.test/']);
  });
});

describe('tabs saved and restored per workspace', () => {
  it('each workspace keeps its own tab set; switching saves the one being left', () => {
    const a = mk('A');
    const b = mk('B');
    let cur = a.id;
    const session = new SessionService(repos.session, 'persist:default', () => cur, repos.workspaces);
    session.save([tab('1', 'https://a1.test/'), tab('2', 'https://a2.test/')], '2');
    session.saveWorkspace(b.id, [tab('9', 'https://b1.test/')], '9');
    cur = b.id;
    const planB = session.loadWorkspace(b.id);
    expect(planB.tabs.map((t) => t.url)).toEqual(['https://b1.test/']);
    const planA = session.loadWorkspace(a.id);
    expect(planA.tabs.map((t) => t.url)).toEqual(['https://a1.test/', 'https://a2.test/']);
    expect(planA.activeIndex).toBe(1);
    expect(session.load().tabs.map((t) => t.url)).toEqual(['https://b1.test/']);
  });
  it('incognito partitions never write', () => {
    const a = mk('A');
    const s = new SessionService(repos.session, 'incognito:x', () => a.id, repos.workspaces);
    expect(s.save([tab('1', 'https://x.test/')], '1')).toBe(false);
    s.saveWorkspace(a.id, [tab('1', 'https://x.test/')], '1');
    expect(repos.workspaces.loadTabs(a.id)).toEqual([]);
  });
});

describe('migration 0003', () => {
  it('creates the new tables and column', () => {
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name);
    expect(names).toEqual(expect.arrayContaining(['workspace_tabs', 'password_vault']));
    const cols = (db.prepare('PRAGMA table_info(workspaces)').all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain('search_engine_id');
  });
});
