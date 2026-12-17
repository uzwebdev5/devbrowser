import { describe, expect, it } from 'vitest';
import { openMemoryDatabase } from '../../database';
import { NullDownloadRepository } from '../../database/repositories/download-repository';
import { SqliteFilterListRepository } from '../../database/repositories/filter-list-repository';
import { SqlitePermissionRepository, MemoryPermissionStore } from '../../database/repositories/permission-repository';
import { SqliteShieldRepository } from '../../database/repositories/shield-repository';
import { clearIncognitoSession, newIncognitoPartition, persistencePolicy } from '../../electron/main/incognito/incognito-session';
import { isIncognitoPartition } from '../../shared/data/partition';

describe('migration 0002 seeds', () => {
  it('seeds three built-in lists (pending) and the global shield row', () => {
    const db = openMemoryDatabase();
    const lists = new SqliteFilterListRepository(db).list();
    expect(lists.map((l) => l.id)).toEqual(['easylist', 'easyprivacy', 'badware']);
    expect(lists.every((l) => l.status === 'pending' && (l.sourceUrl ?? '').startsWith('https://'))).toBe(true);
    expect(new SqliteShieldRepository(db).getGlobal().enabled).toBe(true);
  });
  it('rejects non-https list URLs at the database level', () => {
    const repo = new SqliteFilterListRepository(openMemoryDatabase());
    expect(() => repo.addCustom({ name: 'x', sourceUrl: 'http://example.org/a.txt' })).toThrow();
    expect(repo.addCustom({ name: 'x', sourceUrl: 'https://example.org/a.txt' }).kind).toBe('custom');
  });
});

describe('shield repository', () => {
  it('allowlists and un-allowlists hosts', () => {
    const repo = new SqliteShieldRepository(openMemoryDatabase());
    repo.setSiteEnabled('a.example', false);
    expect(repo.isAllowlisted('a.example')).toBe(true);
    expect(repo.listAllowlist()).toEqual(['a.example']);
    repo.setSiteEnabled('a.example', true);
    expect(repo.isAllowlisted('a.example')).toBe(false);
  });
  it('accumulates aggregate rows and prunes', () => {
    const repo = new SqliteShieldRepository(openMemoryDatabase());
    const row = { bucketTs: 3_600_000, pageHost: 'p.test', requestHost: 'ads.test', category: 'ad' as const, listId: null, count: 2 };
    repo.addBlocked([row, row]);
    expect(repo.summarySince(0)).toEqual([{ category: 'ad', count: 4 }]);
    expect(repo.pruneBefore(10_000_000)).toBe(1);
    expect(repo.summarySince(0)).toEqual([]);
  });
});

describe('permission stores', () => {
  it.each([
    ['sqlite', () => new SqlitePermissionRepository(openMemoryDatabase())],
    ['memory', () => new MemoryPermissionStore()],
  ])('%s: per-origin upsert, delete, clear', (_n, make) => {
    const s = make();
    s.set('https://a.example', 'geolocation', 'allow');
    s.set('https://a.example', 'geolocation', 'deny');
    s.set('https://a.example:8443', 'geolocation', 'allow');
    expect(s.get('https://a.example', 'geolocation')).toBe('deny');
    expect(s.get('https://a.example:8443', 'geolocation')).toBe('allow');
    expect(s.get('http://a.example', 'geolocation')).toBeUndefined();
    expect(s.list()).toHaveLength(2);
    s.deleteOrigin('https://a.example');
    expect(s.list()).toHaveLength(1);
    s.clearAll();
    expect(s.list()).toEqual([]);
  });
  it('memory store writes nothing to the database', () => {
    const db = openMemoryDatabase();
    new MemoryPermissionStore().set('https://a.example', 'camera', 'allow');
    expect((db.prepare('SELECT COUNT(*) c FROM permissions').get() as { c: number }).c).toBe(0);
  });
});

describe('incognito guards', () => {
  it('uses unique non-persistent partitions', () => {
    const a = newIncognitoPartition();
    const b = newIncognitoPartition();
    expect(a).not.toBe(b);
    expect(a.startsWith('persist:')).toBe(false);
    expect(isIncognitoPartition(a)).toBe(true);
  });
  it('policy persists nothing for incognito and everything for persistent partitions', () => {
    expect(Object.values(persistencePolicy(newIncognitoPartition())).some(Boolean)).toBe(false);
    expect(Object.values(persistencePolicy('persist:default')).every(Boolean)).toBe(true);
  });
  it('NullDownloadRepository refuses to record downloads', () => {
    const r = new NullDownloadRepository();
    expect(() => r.insert()).toThrow();
    expect(r.list()).toEqual([]);
  });
  it('cleanup runs every step in order and reports the first error', async () => {
    const calls: string[] = [];
    const step = (n: string, fail = false) => async (): Promise<void> => {
      calls.push(n);
      if (fail) throw new Error(`${n} failed`);
    };
    const err = await clearIncognitoSession({
      closeAllConnections: step('close'),
      clearStorageData: step('storage', true),
      clearCache: step('cache', true),
      clearAuthCache: step('auth'),
      clearHostResolverCache: step('dns'),
    });
    expect(calls).toEqual(['close', 'storage', 'cache', 'auth', 'dns']);
    expect(err?.message).toBe('storage failed');
  });
});
