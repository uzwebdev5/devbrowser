import { beforeEach, describe, expect, it } from 'vitest';
import { createRepositories, openMemoryDatabase, type Repositories } from '../../database';
import { HistoryService } from '../../electron/main/history/history-service';
import { isIncognitoPartition, isPersistentPartition } from '../../shared/data/partition';
import { normalizeHistoryUrl } from '../../shared/bookmarks/url';

let repos: Repositories;
let svc: HistoryService;
let t = 1_700_000_000_000;

beforeEach(() => {
  repos = createRepositories(openMemoryDatabase());
  t = 1_700_000_000_000;
  svc = new HistoryService(repos.history, () => (t += 1000));
});

describe('partition classification', () => {
  it('only persist:<name> partitions are persistent; everything else is incognito', () => {
    expect(isPersistentPartition('persist:default')).toBe(true);
    expect(isIncognitoPartition('persist:default')).toBe(false);
    for (const p of ['incognito-1', '', 'persist:', 'temp', 'xpersist:x']) expect(isIncognitoPartition(p)).toBe(true);
  });
});

describe('HistoryService incognito guard', () => {
  it('never records a visit for a non-persistent (incognito) partition', () => {
    expect(svc.recordVisit({ partition: 'incognito-abc', url: 'https://secret.test/', title: 'Secret', transition: 'typed' })).toBeNull();
    expect(svc.recordVisit({ partition: '', url: 'https://secret.test/', transition: 'link' })).toBeNull();
    expect(repos.history.count()).toBe(0);
  });
  it('records for the persistent partition', () => {
    const id = svc.recordVisit({ partition: 'persist:default', url: 'https://ok.test/page#frag', title: ' Hello ', transition: 'typed' });
    expect(id).toBeTruthy();
    expect(svc.search({}).entries[0]).toMatchObject({ url: 'https://ok.test/page', host: 'ok.test', title: 'Hello', transition: 'typed' });
  });
  it('skips non-web URLs and strips credentials and fragments', () => {
    for (const u of ['devbrowser://newtab', 'javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'about:blank', 'not a url']) {
      expect(svc.recordVisit({ partition: 'persist:default', url: u, transition: 'link' })).toBeNull();
    }
    expect(normalizeHistoryUrl('https://user:pw@Example.COM/a?b=1#c')).toEqual({ url: 'https://example.com/a?b=1', host: 'example.com' });
    expect(repos.history.count()).toBe(0);
  });
});

describe('HistoryService queries', () => {
  it('searches, filters by date, deletes an entry and clears by range', () => {
    const a = svc.recordVisit({ partition: 'persist:default', url: 'https://a.test/', title: 'Apple', transition: 'link' }) as string;
    t += 2 * 3_600_000;
    svc.recordVisit({ partition: 'persist:default', url: 'https://b.test/', title: 'Banana', transition: 'link' });
    expect(svc.search({ text: 'banana' }).entries).toHaveLength(1);
    expect(svc.search({ from: t - 1000 }).entries).toHaveLength(1);
    expect(svc.delete(a)).toBe(true);
    expect(svc.search({}).entries).toHaveLength(1);
    expect(svc.clear('hour')).toBe(1);
    expect(svc.search({}).entries).toHaveLength(0);
  });
  it('clear(all) removes everything; paging reports hasMore', () => {
    for (let i = 0; i < 5; i++) svc.recordVisit({ partition: 'persist:default', url: `https://a.test/${i}`, transition: 'link' });
    const page = svc.search({ limit: 2 });
    expect(page.entries).toHaveLength(2);
    expect(page.hasMore).toBe(true);
    expect(svc.clear('all')).toBe(5);
  });
  it('updates the title of a recorded visit', () => {
    const id = svc.recordVisit({ partition: 'persist:default', url: 'https://a.test/', transition: 'link' }) as string;
    svc.updateTitle(id, 'Later title');
    expect(svc.search({}).entries[0]?.title).toBe('Later title');
  });
});
