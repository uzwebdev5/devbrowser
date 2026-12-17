import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ENGINE_VERSION } from '@ghostery/adblocker';
import { createRepositories, openMemoryDatabase, type Repositories } from '../../database';
import { ShieldMatcher } from '../../electron/main/shield/engine';
import { FilterCache } from '../../electron/main/shield/filter-cache';
import { FilterListService, readLimited, type ListFetch, type ListResponse } from '../../electron/main/shield/filter-list-service';
import { listVersionOf, validateCustomRules, validateListBytes } from '../../electron/main/shield/list-validation';
import { validateListUrl } from '../../shared/privacy/list-url';

const fx = (name: string): string => readFileSync(join(__dirname, '../fixtures/filters', name), 'utf8');
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const SITE = 'https://news.example/';

describe('validateListBytes', () => {
  it('accepts plain filter text and strips a BOM', () => {
    const r = validateListBytes(enc('\ufeff||ads.test^\n'), 'text/plain; charset=utf-8');
    expect(r).toEqual({ ok: true, text: '||ads.test^\n' });
  });
  it('rejects empty, oversize, binary, non-UTF-8, HTML error pages and odd content types', () => {
    expect(validateListBytes(new Uint8Array(0), null)).toMatchObject({ ok: false });
    expect(validateListBytes(new Uint8Array(1025), null, 1024)).toMatchObject({ ok: false, reason: expect.stringContaining('larger') });
    expect(validateListBytes(new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0, 1, 2, 3]), null)).toMatchObject({ ok: false, reason: expect.stringContaining('binary') });
    expect(validateListBytes(new Uint8Array([0xff, 0xfe, 0xfd, 0x41]), null)).toMatchObject({ ok: false, reason: expect.stringContaining('UTF-8') });
    expect(validateListBytes(enc('<!DOCTYPE html><html><body>404 Not Found</body></html>'), 'text/plain')).toMatchObject({ ok: false, reason: expect.stringContaining('web page') });
    expect(validateListBytes(enc('  <html lang="en"><head></head></html>'), null)).toMatchObject({ ok: false });
    expect(validateListBytes(enc('||ads.test^'), 'text/html; charset=utf-8')).toMatchObject({ ok: false, reason: expect.stringContaining('web page') });
    expect(validateListBytes(enc('||ads.test^'), 'application/json')).toMatchObject({ ok: false });
    expect(validateListBytes(enc('||ads.test^'), 'image/png')).toMatchObject({ ok: false });
    expect(validateListBytes(enc('||ads.test^'), 'application/octet-stream')).toMatchObject({ ok: true });
  });
  it('reads the list version header and validates custom rules text', () => {
    expect(listVersionOf('[Adblock]\n! Version: 202612170001\n||a^')).toBe('202612170001');
    expect(listVersionOf('||a^')).toBeNull();
    expect(validateCustomRules('||a.test^')).toMatchObject({ ok: true });
    expect(validateCustomRules('x'.repeat(300_000))).toMatchObject({ ok: false });
    expect(validateCustomRules('a\u0000b')).toMatchObject({ ok: false });
    expect(validateCustomRules('x\n'.repeat(6000))).toMatchObject({ ok: false });
  });
  it('validates list URLs: https only, no credentials', () => {
    expect(validateListUrl('https://lists.example.org/a.txt')).toMatchObject({ ok: true });
    expect(validateListUrl('http://lists.example.org/a.txt')).toMatchObject({ ok: false });
    expect(validateListUrl('file:///etc/passwd')).toMatchObject({ ok: false });
    expect(validateListUrl('javascript:alert(1)')).toMatchObject({ ok: false });
    expect(validateListUrl('https://user:pw@lists.example.org/a.txt')).toMatchObject({ ok: false });
    expect(validateListUrl('https://localhost/a.txt')).toMatchObject({ ok: false });
    expect(validateListUrl('')).toMatchObject({ ok: false });
  });
});

describe('readLimited', () => {
  const res = (body: Uint8Array | string, headers: Record<string, string> = {}): ListResponse =>
    new Response(body as never, { status: 200, headers }) as unknown as ListResponse;
  it('reads small bodies and refuses oversize ones (declared or streamed)', async () => {
    expect(new TextDecoder().decode(await readLimited(res('hello'), 100))).toBe('hello');
    await expect(readLimited(res('x'.repeat(200)), 100)).rejects.toThrow(/larger/);
    await expect(readLimited({ status: 200, headers: { get: (n) => (n === 'content-length' ? '999999' : null) }, body: null }, 100)).rejects.toThrow(/larger/);
  });
});

describe('FilterListService', () => {
  let dir: string;
  let repos: Repositories;
  let matcher: ShieldMatcher;
  let cache: FilterCache;
  let clock: number;
  let responses: (url: string, init: { headers: Record<string, string> }) => Response | Promise<Response> | Error;
  let requests: { url: string; headers: Record<string, string> }[];
  let svc: FilterListService;

  const fetchImpl: ListFetch = async (url, init) => {
    requests.push({ url, headers: init.headers });
    const r = responses(url, init);
    if (r instanceof Error) throw r;
    return (await r) as unknown as ListResponse;
  };
  const make = (): FilterListService => new FilterListService({ repo: repos.filterLists, shield: repos.shield, cache, matcher, fetch: fetchImpl, now: () => clock });
  const ok = (body: string, headers: Record<string, string> = {}): Response => new Response(body, { status: 200, headers: { 'content-type': 'text/plain', ...headers } });
  const blocked = (url: string): boolean => matcher.match({ url, sourceUrl: SITE, type: 'script' }).blocked;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'filters-'));
    repos = createRepositories(openMemoryDatabase(), () => clock);
    matcher = new ShieldMatcher();
    cache = new FilterCache(dir);
    clock = 1_700_000_000_000;
    requests = [];
    responses = () => new Response('', { status: 404 });
    svc = make();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  it('seeds the builtin lists as configuration only, nothing downloaded', () => {
    const lists = repos.filterLists.list();
    expect(lists.map((l) => l.id)).toEqual(['easylist', 'easyprivacy', 'badware']);
    expect(lists.every((l) => l.status === 'pending' && l.sha256 === null && l.sourceUrl?.startsWith('https://'))).toBe(true);
    expect(matcher.activeRules).toBe(0);
  });

  it('downloads, validates, activates and caches a list (200)', async () => {
    responses = () => ok(fx('ads.txt'), { etag: '"v1"', 'last-modified': 'Thu, 17 Dec 2026 10:00:00 GMT' });
    const r = await svc.updateList('easylist');
    expect(r.outcome).toBe('updated');
    expect(blocked('https://ads.fixture.test/x.js')).toBe(true);
    const rec = repos.filterLists.get('easylist')!;
    expect(rec).toMatchObject({ status: 'ok', ruleCount: 5, invalidRuleCount: 0, etag: '"v1"', version: '202612170001', lastUpdatedAt: clock });
    expect(rec.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(existsSync(join(dir, 'easylist', 'list.txt'))).toBe(true);
    expect(readdirSync(join(dir, 'easylist')).some((f) => f.startsWith(`engine-${ENGINE_VERSION}-`))).toBe(true);
  });

  it('sends If-None-Match on the next check and keeps the list on 304', async () => {
    responses = () => ok(fx('ads.txt'), { etag: '"v1"' });
    await svc.updateList('easylist');
    responses = () => new Response(null, { status: 304 });
    clock += 1000;
    const r = await svc.updateList('easylist');
    expect(r.outcome).toBe('not-modified');
    expect(requests[1]!.headers['If-None-Match']).toBe('"v1"');
    expect(blocked('https://ads.fixture.test/x.js')).toBe(true);
    expect(repos.filterLists.get('easylist')).toMatchObject({ status: 'ok', lastCheckedAt: clock, lastError: null });
  });

  it('uses If-Modified-Since when there is no ETag', async () => {
    responses = () => ok(fx('ads.txt'), { 'last-modified': 'Thu, 17 Dec 2026 10:00:00 GMT' });
    await svc.updateList('easylist');
    responses = () => new Response(null, { status: 304 });
    await svc.updateList('easylist');
    expect(requests[1]!.headers['If-Modified-Since']).toBe('Thu, 17 Dec 2026 10:00:00 GMT');
  });

  it('a changed list (200) replaces the old one atomically; identical content is "unchanged"', async () => {
    responses = () => ok(fx('ads.txt'));
    await svc.updateList('easylist');
    expect((await svc.updateList('easylist')).outcome).toBe('unchanged');
    responses = () => ok('||newads.fixture.test^\n');
    expect((await svc.updateList('easylist')).outcome).toBe('updated');
    expect(blocked('https://newads.fixture.test/x.js')).toBe(true);
    expect(blocked('https://ads.fixture.test/x.js')).toBe(false);
  });

  it('on failure keeps the old list active and records the error (network error, HTTP 500, HTML page, oversize, binary)', async () => {
    responses = () => ok(fx('ads.txt'));
    await svc.updateList('easylist');
    const before = repos.filterLists.get('easylist')!;
    const failures: [string, () => Response | Error][] = [
      ['network', () => new Error('ECONNRESET')],
      ['http', () => new Response('oops', { status: 500 })],
      ['html', () => ok('<!doctype html><html><body>blocked by proxy</body></html>')],
      ['binary', () => new Response(new Uint8Array([0, 1, 2, 3, 4, 5]), { status: 200, headers: { 'content-type': 'text/plain' } })],
      ['all-invalid', () => ok('bad$$$rule$\n'.repeat(30))],
      ['no-rules', () => ok('! only comments\n! nothing else\n')],
    ];
    for (const [, make] of failures) {
      responses = make;
      clock += 1000;
      const r = await svc.updateList('easylist');
      expect(r.outcome).toBe('failed');
      expect(r.error).toBeTruthy();
      expect(blocked('https://ads.fixture.test/x.js')).toBe(true); // still the old list
    }
    const after = repos.filterLists.get('easylist')!;
    expect(after.sha256).toBe(before.sha256);
    expect(after.status).toBe('ok');
    expect(after.lastError).toBeTruthy();
  });

  it('refuses an oversize streamed body and a redirect to http', async () => {
    responses = () => new Response('x'.repeat(40), { status: 200, headers: { 'content-type': 'text/plain', 'content-length': String(99_999_999) } });
    expect((await svc.updateList('easylist')).outcome).toBe('failed');
    const redirected = ok(fx('ads.txt'));
    Object.defineProperty(redirected, 'url', { value: 'http://evil.example/list.txt' });
    responses = () => redirected;
    const r = await svc.updateList('easylist');
    expect(r.outcome).toBe('failed');
    expect(r.error).toMatch(/non-HTTPS/);
  });

  it('a timeout aborts the download', async () => {
    const slow = new FilterListService({
      repo: repos.filterLists, shield: repos.shield, cache, matcher, now: () => clock, timeoutMs: 20,
      fetch: (_u, init) => new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted')))),
    });
    const r = await slow.updateList('easylist');
    expect(r).toMatchObject({ outcome: 'failed', error: 'The download timed out' });
  });

  it('backs off after failures: the periodic check waits, a manual update does not', async () => {
    responses = () => new Response('x', { status: 503 });
    await svc.checkDue();
    expect(requests).toHaveLength(3); // three enabled builtin lists, all due
    clock += 60_000;
    await svc.checkDue();
    expect(requests).toHaveLength(3); // backoff: 15 min after the first failure
    clock += 16 * 60_000;
    await svc.checkDue();
    expect(requests).toHaveLength(6);
    clock += 20 * 60_000; // second failure doubles the wait to 30 min
    await svc.checkDue();
    expect(requests).toHaveLength(6);
    await svc.updateAll(); // manual
    expect(requests).toHaveLength(9);
  });

  it('periodic check skips lists that were checked recently and disabled lists', async () => {
    responses = () => ok(fx('ads.txt'));
    await svc.updateAll();
    const n = requests.length;
    clock += 3_600_000;
    await svc.checkDue();
    expect(requests.length).toBe(n); // checked an hour ago
    clock += 24 * 3_600_000;
    svc.setEnabled('easyprivacy', false);
    await svc.checkDue();
    expect(requests.length).toBe(n + 2);
    expect(requests.some((r, i) => i >= n && r.url.includes('easyprivacy'))).toBe(false);
  });

  it('loads cached lists at startup without any network access (serialized engine), and rebuilds when it is gone', async () => {
    responses = () => ok(fx('ads.txt'));
    await svc.updateList('easylist');
    // new process: fresh matcher, same cache + database
    matcher = new ShieldMatcher();
    let called = 0;
    responses = () => { called += 1; return new Response('', { status: 500 }); };
    svc = make();
    await svc.init();
    expect(called).toBe(0);
    expect(blocked('https://ads.fixture.test/x.js')).toBe(true);
    // delete the serialized engine: rebuilt from list.txt
    for (const f of readdirSync(join(dir, 'easylist'))) if (f.endsWith('.bin')) rmSync(join(dir, 'easylist', f));
    matcher = new ShieldMatcher();
    svc = make();
    await svc.init();
    expect(blocked('https://ads.fixture.test/x.js')).toBe(true);
    expect(readdirSync(join(dir, 'easylist')).some((f) => f.endsWith('.bin'))).toBe(true);
    // corrupt serialized engine: also rebuilt
    const bin = readdirSync(join(dir, 'easylist')).find((f) => f.endsWith('.bin'))!;
    writeFileSync(join(dir, 'easylist', bin), new Uint8Array([9, 9, 9]));
    matcher = new ShieldMatcher();
    svc = make();
    await svc.init();
    expect(blocked('https://ads.fixture.test/x.js')).toBe(true);
  });

  it('marks a list as error (not a crash) when its cache has vanished', async () => {
    responses = () => ok(fx('ads.txt'));
    await svc.updateList('easylist');
    rmSync(join(dir, 'easylist'), { recursive: true, force: true });
    matcher = new ShieldMatcher();
    svc = make();
    await svc.init();
    expect(repos.filterLists.get('easylist')!.status).toBe('error');
    expect(blocked('https://ads.fixture.test/x.js')).toBe(false);
  });

  it('keeps the previous version and can roll back to it', async () => {
    responses = () => ok(fx('ads.txt'));
    await svc.updateList('easylist');
    responses = () => ok('||v2.fixture.test^\n');
    await svc.updateList('easylist');
    expect(blocked('https://v2.fixture.test/x.js')).toBe(true);
    await svc.rollback('easylist');
    expect(blocked('https://v2.fixture.test/x.js')).toBe(false);
    expect(blocked('https://ads.fixture.test/x.js')).toBe(true);
    await expect(new FilterListService({ repo: repos.filterLists, shield: repos.shield, cache: new FilterCache(join(dir, 'empty')), matcher, fetch: fetchImpl }).rollback('easyprivacy')).rejects.toThrow(/previous version/);
  });

  it('disabling a list removes its rules; enabling reloads them from the cache', async () => {
    responses = () => ok(fx('ads.txt'));
    await svc.updateList('easylist');
    svc.setEnabled('easylist', false);
    expect(blocked('https://ads.fixture.test/x.js')).toBe(false);
    expect(svc.dtos().find((d) => d.id === 'easylist')!.status).toBe('disabled');
    svc.setEnabled('easylist', true);
    await new Promise((r) => setTimeout(r, 50));
    expect(blocked('https://ads.fixture.test/x.js')).toBe(true);
  });

  it('adds and removes a custom list; rejects non-https, duplicates and an excess of lists', async () => {
    responses = () => ok('||custom-ads.fixture.test^\n');
    const added = await svc.addCustom('https://lists.example.org/my.txt', 'Mine');
    expect(added.update.outcome).toBe('updated');
    expect(added.list).toMatchObject({ kind: 'custom', name: 'Mine', status: 'ok', ruleCount: 1 });
    expect(blocked('https://custom-ads.fixture.test/a.js')).toBe(true);
    await expect(svc.addCustom('https://lists.example.org/my.txt')).rejects.toThrow(/already added/);
    await expect(svc.addCustom('http://lists.example.org/x.txt')).rejects.toThrow(/https/);
    await svc.removeCustom(added.list.id);
    expect(blocked('https://custom-ads.fixture.test/a.js')).toBe(false);
    expect(existsSync(join(dir, added.list.id))).toBe(false);
    expect(() => repos.filterLists.deleteCustom('easylist')).toThrow();
    for (let i = 0; i < 10; i++) await svc.addCustom(`https://lists.example.org/l${i}.txt`);
    await expect(svc.addCustom('https://lists.example.org/l-extra.txt')).rejects.toThrow(/At most/);
  });

  it('a failing custom list is stored with its error and never breaks the others', async () => {
    responses = (url) => (url.includes('good') ? ok(fx('ads.txt')) : ok('<html>nope</html>'));
    await svc.addCustom('https://lists.example.org/good.txt');
    const bad = await svc.addCustom('https://lists.example.org/bad.txt');
    expect(bad.update.outcome).toBe('failed');
    expect(bad.list.status).toBe('error');
    expect(blocked('https://ads.fixture.test/x.js')).toBe(true);
  });

  it('custom rules: compiled, persisted, invalid lines reported, hostile ones tolerated', () => {
    const r = svc.setCustomRules('||mine.example^\n||x.example^$no-such-option\n/(a+)+$/\nexample.com##.ad');
    expect(r.rules).toBe(1);
    expect(r.invalid.length).toBeGreaterThanOrEqual(2);
    expect(repos.shield.getGlobal().customRules).toContain('||mine.example^');
    expect(matcher.match({ url: 'https://mine.example/a.js', sourceUrl: SITE, type: 'script' }).blocked).toBe(true);
    expect(() => svc.setCustomRules('x'.repeat(300_000))).toThrow();
    svc.setCustomRules('');
    expect(matcher.match({ url: 'https://mine.example/a.js', sourceUrl: SITE, type: 'script' }).blocked).toBe(false);
  });

  it('custom rules are re-applied at startup', async () => {
    svc.setCustomRules('||mine.example^');
    matcher = new ShieldMatcher();
    svc = make();
    await svc.init();
    expect(matcher.match({ url: 'https://mine.example/a.js', sourceUrl: SITE, type: 'script' }).blocked).toBe(true);
  });

  it('cache ids that could address another directory are rejected', async () => {
    await expect(cache.saveList('../evil', 'x')).rejects.toThrow();
    await expect(cache.readEngine('a/b', 1, 'abcdef')).resolves.toBeNull();
  });
});
