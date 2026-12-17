import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRepositories, openMemoryDatabase, type Repositories } from '../../database';
import { inTransaction } from '../../database/connection';
import { BookmarkService } from '../../electron/main/bookmarks/bookmark-service';
import { importLegacySettings, SqliteSettingsStore } from '../../electron/main/browser/settings';
import { HistoryService } from '../../electron/main/history/history-service';
import { NewTabService, MAX_BACKGROUND_BYTES } from '../../electron/main/newtab/newtab-service';
import { SessionService, SessionWriter, planRestore, toSavedTabs } from '../../electron/main/session/session-service';
import { SettingsService } from '../../electron/main/settings/settings-service';
import type { TabDto } from '../../shared/browser/types';
import type { SavedTab } from '../../shared/data/types';

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'svc-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

const dto = (id: string, url: string, extra: Partial<TabDto> = {}): TabDto => ({
  id, url, title: id, faviconUrl: null, loading: false, canGoBack: false, canGoForward: false, pinned: false, zoom: 1, security: 'secure', ...extra,
} as TabDto);

describe('session snapshot and restore', () => {
  let repos: Repositories;
  beforeEach(() => {
    repos = createRepositories(openMemoryDatabase());
  });

  it('saves url/title/pinned/order/active and restores them', () => {
    const svc = new SessionService(repos.session, 'persist:default');
    const tabs = [dto('t1', 'https://a.test/', { pinned: true }), dto('t2', 'https://b.test/', { zoom: 1.25 }), dto('t3', 'devbrowser://newtab')];
    expect(svc.save(tabs, 't2')).toBe(true);
    const plan = svc.load();
    expect(plan.tabs.map((t) => t.url)).toEqual(['https://a.test/', 'https://b.test/', 'devbrowser://newtab']);
    expect(plan.tabs[0]?.pinned).toBe(true);
    expect(plan.activeIndex).toBe(1);
    expect(plan.tabs[1]?.zoom).toBe(1.25);
  });

  it('never writes a snapshot for an incognito partition', () => {
    const svc = new SessionService(repos.session, 'incognito-1');
    expect(svc.save([dto('t1', 'https://secret.test/')], 't1')).toBe(false);
    expect(repos.session.loadOpenTabs('main')).toEqual([]);
  });

  it('planRestore drops disallowed URLs, orders pinned first, picks one active tab, caps the count', () => {
    const t = (url: string, o: Partial<SavedTab> = {}): SavedTab => ({ url, title: null, faviconUrl: null, pinned: false, position: 0, isActive: false, zoom: 1, ...o });
    const plan = planRestore([t('javascript:alert(1)'), t('file:///etc/passwd'), t('https://a.test/'), t('https://p.test/', { pinned: true }), t('devbrowser://app/index.html'), t('https://c.test/', { isActive: true })]);
    expect(plan.tabs.map((x) => x.url)).toEqual(['https://p.test/', 'https://a.test/', 'https://c.test/']);
    expect(plan.activeIndex).toBe(2);
    expect(planRestore([t('https://a.test/'), t('https://b.test/')]).activeIndex).toBe(1);
    expect(planRestore(Array.from({ length: 300 }, (_, i) => t(`https://x${i}.test/`))).tabs).toHaveLength(100);
    expect(planRestore([])).toEqual({ tabs: [], activeIndex: 0 });
  });

  it('toSavedTabs maps positions and active flag', () => {
    const saved = toSavedTabs([dto('a', 'https://a.test/'), dto('b', 'https://b.test/')], 'b');
    expect(saved.map((s) => [s.position, s.isActive])).toEqual([[0, false], [1, true]]);
  });

  it('SessionWriter debounces and flushes the latest snapshot; a failing write does not throw', () => {
    const svc = new SessionService(repos.session, 'persist:default');
    const w = new SessionWriter(svc, 60_000);
    w.schedule([dto('a', 'https://a.test/')], 'a');
    w.schedule([dto('b', 'https://b.test/')], 'b');
    expect(repos.session.loadOpenTabs('main')).toEqual([]);
    w.flush();
    expect(repos.session.loadOpenTabs('main').map((x) => x.url)).toEqual(['https://b.test/']);
    const logs: string[] = [];
    const broken = new SessionWriter({ save: () => { throw new Error('disk full'); } } as unknown as SessionService, 1, (m) => logs.push(m));
    expect(() => broken.saveNow([], null)).not.toThrow();
    expect(logs[0]).toMatch(/disk full/);
    expect(repos.session.loadOpenTabs('main')).toHaveLength(1);
  });
});

describe('settings migration from settings.json', () => {
  it('imports once, renames the file, and keeps defaults when absent or corrupt', () => {
    const repos = createRepositories(openMemoryDatabase());
    const settings = new SettingsService(repos.settings);
    const dir = tmp();
    const file = join(dir, 'settings.json');
    writeFileSync(file, JSON.stringify({ theme: 'light', searchEngineId: 'brave' }));
    expect(importLegacySettings(file, settings, repos.searchEngines)).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(`${file}.imported`)).toBe(true);
    const store = new SqliteSettingsStore(settings, repos.searchEngines);
    expect(store.get()).toEqual({ theme: 'light', searchEngineId: 'brave' });
    writeFileSync(file, JSON.stringify({ theme: 'dark', searchEngineId: 'google' }));
    expect(importLegacySettings(file, settings, repos.searchEngines)).toBe(false);
    expect(store.get().theme).toBe('light');

    const fresh = createRepositories(openMemoryDatabase());
    const s2 = new SettingsService(fresh.settings);
    writeFileSync(file, '{broken');
    expect(importLegacySettings(file, s2, fresh.searchEngines)).toBe(false);
    expect(new SqliteSettingsStore(s2, fresh.searchEngines).get()).toEqual({ theme: 'dark', searchEngineId: 'duckduckgo' });
  });

  it('SettingsService validates values and rejects unknown keys', () => {
    const s = new SettingsService(createRepositories(openMemoryDatabase()).settings);
    expect(s.get('startup.mode')).toBe('continue');
    s.set('startup.mode', 'newtab');
    expect(s.get('startup.mode')).toBe('newtab');
    expect(() => s.setUnknown('startup.mode', 'bogus')).toThrow();
    expect(() => s.setUnknown('evil.key', 1)).toThrow();
    expect(() => s.setUnknown('newtab.background', { file: '../../etc/passwd', name: 'x' })).toThrow();
  });

  it('SqliteSettingsStore persists theme and search engine and notifies', () => {
    const repos = createRepositories(openMemoryDatabase());
    const store = new SqliteSettingsStore(new SettingsService(repos.settings), repos.searchEngines);
    const seen: string[] = [];
    store.onChange((x) => seen.push(`${x.theme}/${x.searchEngineId}`));
    store.set({ theme: 'system', searchEngineId: 'bing' });
    expect(seen).toEqual(['system/bing']);
    expect(() => store.set({ searchEngineId: 'nope' })).toThrow();
  });
});

describe('NewTabService', () => {
  let svc: NewTabService;
  let dir: string;
  beforeEach(() => {
    const db = openMemoryDatabase();
    const repos = createRepositories(db);
    dir = join(tmp(), 'newtab');
    svc = new NewTabService(
      new SettingsService(repos.settings),
      new HistoryService(repos.history),
      new BookmarkService(repos.bookmarks, (fn) => inTransaction(db, fn)),
      dir,
      () => 'DuckDuckGo',
      () => 1_700_000_000_000,
    );
  });
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);

  it('speed dial: add, edit, remove, validates URLs and caps at 12', () => {
    const list = svc.addSite({ title: 'Example', url: 'https://example.com' });
    expect(list[0]).toMatchObject({ title: 'Example', url: 'https://example.com/' });
    expect(() => svc.addSite({ title: 'x', url: 'javascript:alert(1)' })).toThrow();
    const id = list[0]?.id as string;
    expect(svc.updateSite(id, { title: '', url: 'https://example.org' })[0]).toMatchObject({ title: 'example.org' });
    expect(() => svc.updateSite('nope', { title: 'a', url: 'https://a.test' })).toThrow();
    expect(svc.removeSite(id)).toEqual([]);
    for (let i = 0; i < 12; i++) svc.addSite({ title: `s${i}`, url: `https://s${i}.test` });
    expect(() => svc.addSite({ title: 'one more', url: 'https://more.test' })).toThrow(/At most/);
    expect(svc.getData().speedDial).toHaveLength(12);
  });

  it('background: copies a valid image under a generated name, serves only that file, replaces and clears', () => {
    const src = join(tmp(), 'My Photo.png');
    writeFileSync(src, png);
    svc.setBackgroundFrom(src);
    const data = svc.getData();
    expect(data.backgroundUrl).toBe('devbrowser://newtab/background/background-1700000000000.png');
    const file = 'background-1700000000000.png';
    expect(svc.backgroundPathFor(file)).toBe(join(dir, file));
    expect(svc.backgroundPathFor('background-1.png')).toBeNull();
    expect(svc.backgroundPathFor('../../etc/passwd')).toBeNull();
    svc.clearBackground();
    expect(svc.getData().backgroundUrl).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('background: rejects non-images (even with an image extension), directories, and oversize files', () => {
    const d = tmp();
    const fake = join(d, 'evil.png');
    writeFileSync(fake, '<html><script>alert(1)</script></html>');
    expect(() => svc.setBackgroundFrom(fake)).toThrow(/PNG, JPEG/);
    expect(() => svc.setBackgroundFrom(d)).toThrow(/Not a file/);
    const big = join(d, 'big.png');
    writeFileSync(big, Buffer.concat([png, Buffer.alloc(MAX_BACKGROUND_BYTES)]));
    expect(() => svc.setBackgroundFrom(big)).toThrow(/12 MB/);
    mkdirSync(join(d, 'sub'));
    expect(svc.getData().backgroundUrl).toBeNull();
  });

  it('recent sites and bookmarks feed the page', () => {
    const db = openMemoryDatabase();
    const repos = createRepositories(db);
    const hist = new HistoryService(repos.history);
    const marks = new BookmarkService(repos.bookmarks, (fn) => inTransaction(db, fn));
    hist.recordVisit({ partition: 'persist:default', url: 'https://r.test/', title: 'Recent', transition: 'link' });
    marks.add({ url: 'https://m.test/', title: 'Marked' });
    const s = new NewTabService(new SettingsService(repos.settings), hist, marks, tmp(), () => 'X');
    expect(s.getData()).toMatchObject({ recent: [{ title: 'Recent', url: 'https://r.test/' }], bookmarks: [{ title: 'Marked' }] });
  });
});
