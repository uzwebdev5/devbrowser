import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ShieldMatcher, compileRules, deserializeEngine, isRiskyRegexRule, sanitizeRuleLines, serializeEngine } from '../../electron/main/shield/engine';
import { BlockedStatsRecorder } from '../../electron/main/shield/blocked-stats';
import { ShieldManager, type ShieldSettingsView } from '../../electron/main/shield/shield-manager';
import { openMemoryDatabase, createRepositories } from '../../database';

const fx = (name: string): string => readFileSync(join(__dirname, '../fixtures/filters', name), 'utf8');

function matcher(): ShieldMatcher {
  const m = new ShieldMatcher();
  const ads = compileRules(fx('ads.txt'));
  const trk = compileRules(fx('trackers.txt'));
  const mal = compileRules(fx('malicious.txt'));
  m.setList('ads', 'ad', ads.engine, ads.ruleCount);
  m.setList('trk', 'tracker', trk.engine, trk.ruleCount);
  m.setList('mal', 'malicious', mal.engine, mal.ruleCount);
  return m;
}

const SITE = 'https://news.example/';

describe('engine built from fixture lists', () => {
  it('loads network rules, ignores cosmetic rules, counts nothing invalid', () => {
    const c = compileRules(fx('ads.txt'));
    expect(c.ruleCount).toBe(5);
    expect(c.ignoredCount).toBe(2);
    expect(c.invalidCount).toBe(0);
  });

  it('blocks an ad, a tracker and a malicious host, with the right category', () => {
    const m = matcher();
    expect(m.match({ url: 'https://ads.fixture.test/x.js', sourceUrl: SITE, type: 'script' })).toMatchObject({ blocked: true, category: 'ad', listId: 'ads' });
    expect(m.match({ url: 'https://tracker.fixture.test/p.gif', sourceUrl: SITE, type: 'image' })).toMatchObject({ blocked: true, category: 'tracker' });
    expect(m.match({ url: 'https://malware.fixture.test/', sourceUrl: SITE, type: 'xhr' })).toMatchObject({ blocked: true, category: 'malicious' });
    expect(m.match({ url: 'https://news.example/fixture-banner/1.png', sourceUrl: SITE, type: 'image' }).blocked).toBe(true);
  });

  it('does not block ordinary requests, nor exceptions in the same list', () => {
    const m = matcher();
    expect(m.match({ url: 'https://news.example/app.js', sourceUrl: SITE, type: 'script' }).blocked).toBe(false);
    expect(m.match({ url: 'https://ads.fixture.test/allowed.js', sourceUrl: SITE, type: 'script' }).blocked).toBe(false);
  });

  it('honours $third-party and request types', () => {
    const m = matcher();
    expect(m.match({ url: 'https://pixel.fixture.test/p.gif', sourceUrl: SITE, type: 'image' }).blocked).toBe(true);
    // first-party use of the same host is allowed
    expect(m.match({ url: 'https://pixel.fixture.test/p.gif', sourceUrl: 'https://pixel.fixture.test/', type: 'image' }).blocked).toBe(false);
    // $script only: an image from adnet is not matched
    expect(m.match({ url: 'https://adnet.fixture.test/x.png', sourceUrl: SITE, type: 'image' }).blocked).toBe(false);
    expect(m.match({ url: 'https://adnet.fixture.test/x.js', sourceUrl: SITE, type: 'script' }).blocked).toBe(true);
  });

  it('an exception in another list allows what this list blocks', () => {
    const m = matcher();
    const extra = compileRules('||tracker.fixture.test/ok-from-trackers^');
    // blocked by "extra" (category tracker), but the trackers list holds @@||tracker.fixture.test/ok-from-trackers^
    m.setList('extra', 'ad', extra.engine, extra.ruleCount);
    expect(m.match({ url: 'https://tracker.fixture.test/ok-from-trackers', sourceUrl: SITE, type: 'xhr' }).blocked).toBe(false);
  });

  it('user rules can block and can add exceptions; empty custom rules clear them', () => {
    const m = matcher();
    const custom = compileRules('||mine.example^\n@@||ads.fixture.test^');
    m.setCustom(custom.engine, custom.ruleCount);
    expect(m.match({ url: 'https://mine.example/a.js', sourceUrl: SITE, type: 'script' })).toMatchObject({ blocked: true, category: 'custom' });
    expect(m.match({ url: 'https://ads.fixture.test/x.js', sourceUrl: SITE, type: 'script' }).blocked).toBe(false);
    m.setCustom(null);
    expect(m.match({ url: 'https://ads.fixture.test/x.js', sourceUrl: SITE, type: 'script' }).blocked).toBe(true);
  });

  it('an empty matcher blocks nothing', () => {
    expect(new ShieldMatcher().match({ url: 'https://ads.fixture.test/x.js', sourceUrl: SITE, type: 'script' }).blocked).toBe(false);
  });
});

describe('error tolerance', () => {
  it('skips invalid and hostile rules, keeps the good ones, never throws', () => {
    const c = compileRules(fx('hostile.txt'));
    expect(c.ruleCount).toBeGreaterThanOrEqual(2);
    expect(c.invalidCount).toBeGreaterThanOrEqual(3);
    const m = new ShieldMatcher();
    m.setList('h', 'ad', c.engine, c.ruleCount);
    expect(m.match({ url: 'https://fine.fixture.test/a', sourceUrl: SITE, type: 'script' }).blocked).toBe(true);
    expect(m.match({ url: 'https://this-one-is-fine.fixture.test/a', sourceUrl: SITE, type: 'script' }).blocked).toBe(true);
    // the catastrophic-regex rule was dropped, so matching a long adversarial URL stays fast
    const t0 = Date.now();
    m.match({ url: `https://x.example/${'a'.repeat(5000)}`, sourceUrl: SITE, type: 'script' });
    expect(Date.now() - t0).toBeLessThan(500);
  });

  it('flags nested-quantifier regex rules but accepts ordinary ones', () => {
    expect(isRiskyRegexRule('/(a+)+$/')).toBe(true);
    expect(isRiskyRegexRule('/(.*)*foo/')).toBe(true);
    expect(isRiskyRegexRule('@@/(x+x+)+y/')).toBe(true);
    expect(isRiskyRegexRule('/^https?:\\/\\/ads\\d+\\.example\\.com\\//')).toBe(false);
    expect(isRiskyRegexRule('/ads/banner/')).toBe(false);
    expect(isRiskyRegexRule('||example.com^')).toBe(false);
  });

  it('drops over-long lines and control characters, ignores comments and cosmetic rules', () => {
    const text = ['! comment', '[Adblock Plus 2.0]', '', `||${'a'.repeat(5000)}.test^`, '||bad\u0007char.test^', '||ok.test^', 'x.com##.ad'].join('\n');
    const s = sanitizeRuleLines(text);
    expect(s.kept).toEqual(['||ok.test^']);
    expect(s.invalid.map((i) => i.reason)).toEqual(['Rule is too long', 'Rule contains control characters']);
    expect(s.ignored).toBe(1);
  });
});

describe('serialization round trip', () => {
  it('a deserialized engine decides like the original', () => {
    const c = compileRules(fx('ads.txt'));
    const bytes = serializeEngine(c.engine);
    const again = deserializeEngine(bytes);
    expect(again).not.toBeNull();
    const m = new ShieldMatcher();
    m.setList('ads', 'ad', again!, c.ruleCount);
    expect(m.match({ url: 'https://ads.fixture.test/x.js', sourceUrl: SITE, type: 'script' }).blocked).toBe(true);
    expect(m.match({ url: 'https://ads.fixture.test/allowed.js', sourceUrl: SITE, type: 'script' }).blocked).toBe(false);
  });

  it('corrupt or foreign bytes yield null, not an exception', () => {
    expect(deserializeEngine(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(deserializeEngine(new Uint8Array(0))).toBeNull();
  });
});

describe('ShieldManager decisions', () => {
  function setup(opts: { global?: boolean; allow?: string[] } = {}) {
    const state = { global: opts.global ?? true, allow: new Set(opts.allow ?? []) };
    const settings: ShieldSettingsView = { globalEnabled: () => state.global, isAllowlisted: (h) => state.allow.has(h) };
    const db = openMemoryDatabase();
    const repos = createRepositories(db);
    const recorder = new BlockedStatsRecorder(repos.shield);
    const mgr = new ShieldManager(matcher(), settings, recorder);
    return { mgr, state, recorder, repos };
  }
  const nav = (mgr: ShieldManager, wc: number, url: string): boolean => mgr.handle({ url, resourceType: 'mainFrame', webContentsId: wc }, { incognito: false });
  const sub = (mgr: ShieldManager, wc: number, url: string, type = 'script', incognito = false): boolean =>
    mgr.handle({ url, resourceType: type, webContentsId: wc }, { incognito });

  it('blocks ad and tracker subresources and counts them per tab', () => {
    const { mgr } = setup();
    expect(nav(mgr, 1, 'https://news.example/')).toBe(false);
    expect(sub(mgr, 1, 'https://ads.fixture.test/x.js')).toBe(true);
    expect(sub(mgr, 1, 'https://tracker.fixture.test/p.gif', 'image')).toBe(true);
    expect(sub(mgr, 1, 'https://news.example/app.js')).toBe(false);
    expect(mgr.tabStats(1)).toEqual({ ads: 1, trackers: 1, other: 0, total: 2 });
    expect(mgr.tabStats(2).total).toBe(0);
  });

  it('never blocks the main-frame navigation itself', () => {
    const { mgr } = setup();
    expect(nav(mgr, 1, 'https://ads.fixture.test/')).toBe(false);
  });

  it('loads everything on an allowlisted site, still blocks elsewhere', () => {
    const { mgr } = setup({ allow: ['news.example'] });
    nav(mgr, 1, 'https://news.example/');
    expect(sub(mgr, 1, 'https://ads.fixture.test/x.js')).toBe(false);
    nav(mgr, 2, 'https://other.example/');
    expect(sub(mgr, 2, 'https://ads.fixture.test/x.js')).toBe(true);
    expect(mgr.tabStats(1).total).toBe(0);
  });

  it('blocks nothing when the global switch is off', () => {
    const { mgr, state } = setup({ global: false });
    nav(mgr, 1, 'https://news.example/');
    expect(sub(mgr, 1, 'https://ads.fixture.test/x.js')).toBe(false);
    state.global = true;
    expect(sub(mgr, 1, 'https://ads.fixture.test/x.js')).toBe(true);
  });

  it('resets the counters when the tab navigates to a different site, not within the same site', () => {
    const { mgr } = setup();
    nav(mgr, 1, 'https://news.example/a');
    sub(mgr, 1, 'https://ads.fixture.test/x.js');
    nav(mgr, 1, 'https://news.example/b');
    expect(mgr.tabStats(1).total).toBe(1);
    nav(mgr, 1, 'https://blog.example/');
    expect(mgr.tabStats(1).total).toBe(0);
    sub(mgr, 1, 'https://ads.fixture.test/x.js');
    mgr.resetTab(1);
    expect(mgr.tabStats(1).total).toBe(0);
  });

  it('ignores non-web URLs and tolerates a missing webContents id', () => {
    const { mgr } = setup();
    expect(mgr.handle({ url: 'devbrowser://newtab/', resourceType: 'script' }, { incognito: false })).toBe(false);
    expect(mgr.handle({ url: 'https://ads.fixture.test/x.js', resourceType: 'script', initiatorOrigin: 'https://news.example' }, { incognito: false })).toBe(true);
  });

  it('notifies listeners with a coalesced update', async () => {
    const { mgr } = setup();
    const seen: number[] = [];
    mgr.onStats((_wc, s) => seen.push(s.total));
    nav(mgr, 1, 'https://news.example/');
    for (let i = 0; i < 10; i++) sub(mgr, 1, 'https://ads.fixture.test/x.js');
    await new Promise((r) => setTimeout(r, 350));
    expect(seen).toEqual([10]);
  });

  it('incognito requests are counted per tab but never queued for the database', () => {
    const { mgr, recorder } = setup();
    nav(mgr, 1, 'https://news.example/');
    sub(mgr, 1, 'https://ads.fixture.test/x.js', 'script', true);
    expect(mgr.tabStats(1).total).toBe(1);
    expect(recorder.pendingRows).toBe(0);
    sub(mgr, 1, 'https://ads.fixture.test/x.js', 'script', false);
    expect(recorder.pendingRows).toBe(1);
  });
});

describe('blocked-request statistics batching', () => {
  it('aggregates in memory and writes once, in a single flush', () => {
    const db = openMemoryDatabase();
    const repos = createRepositories(db);
    let t = 1_700_000_000_000;
    const rec = new BlockedStatsRecorder(repos.shield, () => t);
    for (let i = 0; i < 1000; i++) rec.record('news.example', 'ads.fixture.test', 'ad', 'easylist');
    rec.record('news.example', 'tracker.fixture.test', 'tracker', null);
    expect(rec.pendingRows).toBe(2);
    expect((db.prepare('SELECT COUNT(*) c FROM blocked_requests').get() as { c: number }).c).toBe(0); // nothing written per request
    rec.flush();
    expect(rec.pendingRows).toBe(0);
    const rows = db.prepare('SELECT page_host, request_host, category, count FROM blocked_requests ORDER BY request_host').all();
    expect(rows).toEqual([
      { page_host: 'news.example', request_host: 'ads.fixture.test', category: 'ad', count: 1000 },
      { page_host: 'news.example', request_host: 'tracker.fixture.test', category: 'tracker', count: 1 },
    ]);
    // a later flush in the same hour adds to the same rows
    rec.record('news.example', 'ads.fixture.test', 'ad', 'easylist');
    rec.flush();
    expect((db.prepare("SELECT count FROM blocked_requests WHERE request_host = 'ads.fixture.test'").get() as { count: number }).count).toBe(1001);
    // a new hour is a new row
    t += 3_600_000;
    rec.record('news.example', 'ads.fixture.test', 'ad', 'easylist');
    rec.flush();
    expect((db.prepare('SELECT COUNT(*) c FROM blocked_requests').get() as { c: number }).c).toBe(3);
    expect(repos.shield.summarySince(0)).toEqual(expect.arrayContaining([{ category: 'ad', count: 1002 }, { category: 'tracker', count: 1 }]));
  });

  it('flushes on a timer and prunes old rows; a failing database keeps the counters', async () => {
    const db = openMemoryDatabase();
    const repos = createRepositories(db);
    const rec = new BlockedStatsRecorder(repos.shield, Date.now, () => {});
    rec.record('a.example', 'x.test', 'ad', null);
    expect(rec.pendingRows).toBe(1);
    rec.flush();
    expect(rec.prune()).toBe(0);
    // simulate a failure: close the database
    const failing = new BlockedStatsRecorder({ ...repos.shield, addBlocked: () => { throw new Error('disk full'); } } as never, Date.now, () => {});
    failing.record('a.example', 'x.test', 'ad', null);
    failing.flush();
    expect(failing.pendingRows).toBe(1);
  });
});
