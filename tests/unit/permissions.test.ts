import { describe, expect, it, vi } from 'vitest';
import { MemoryPermissionStore, createRepositories, openMemoryDatabase } from '../../database';
import {
  PermissionManager,
  PopupGate,
  POPUP_GESTURE_WINDOW_MS,
  type PermissionPrompter,
  type PromptAnswer,
  type PromptRequest,
} from '../../electron/main/permissions/permission-manager';
import { PromptQueue } from '../../electron/main/permissions/prompt-queue';
import { exactOrigin, hostnameOf, sameOrigin } from '../../shared/privacy/origin';
import { evaluate, mapElectronPermission, requestOrigin } from '../../shared/privacy/permissions';

describe('exact origins', () => {
  it('canonicalises scheme, host case, default ports, IDN and userinfo', () => {
    expect(exactOrigin('https://Example.COM/path?q=1#x')).toBe('https://example.com');
    expect(exactOrigin('https://example.com:443/')).toBe('https://example.com');
    expect(exactOrigin('http://example.com:80/')).toBe('http://example.com');
    expect(exactOrigin('https://user:pw@example.com/')).toBe('https://example.com');
    expect(exactOrigin('https://bücher.example/')).toBe('https://xn--bcher-kva.example');
    expect(exactOrigin('http://[::1]:8080/a')).toBe('http://[::1]:8080');
  });
  it('rejects anything that is not an http(s) origin', () => {
    for (const v of ['null', '', 'file:///etc/passwd', 'data:text/html,hi', 'blob:https://a.com/1', 'devbrowser://settings/privacy', 'about:blank', 'javascript:alert(1)', 'not a url', 'https://', undefined, null]) {
      expect(exactOrigin(v as string)).toBeNull();
    }
    expect(exactOrigin('x'.repeat(9000))).toBeNull();
  });
  it('compares origins exactly: scheme, host and port all matter', () => {
    expect(sameOrigin('https://a.com/x', 'https://a.com/y')).toBe(true);
    expect(sameOrigin('https://a.com', 'https://a.com:443')).toBe(true);
    expect(sameOrigin('https://a.com', 'http://a.com')).toBe(false);
    expect(sameOrigin('https://a.com', 'https://a.com:8443')).toBe(false);
    expect(sameOrigin('https://a.com', 'https://www.a.com')).toBe(false);
    expect(sameOrigin('https://a.com', 'https://a.com.evil.com')).toBe(false);
    expect(sameOrigin('https://a.com', 'https://evil.com/https://a.com')).toBe(false);
    expect(sameOrigin('https://a.com@evil.com/', 'https://a.com')).toBe(false);
    expect(sameOrigin('null', 'null')).toBe(false);
    expect(sameOrigin(undefined, undefined)).toBe(false);
  });
  it('hostnameOf lower-cases and ignores non-web schemes', () => {
    expect(hostnameOf('https://News.Example:8443/a')).toBe('news.example');
    expect(hostnameOf('wss://x.example/s')).toBe('x.example');
    expect(hostnameOf('devbrowser://newtab')).toBeNull();
    expect(hostnameOf('garbage')).toBeNull();
  });
  it('requestOrigin requires the security origin to agree with the requesting URL', () => {
    expect(requestOrigin('https://a.com/page')).toBe('https://a.com');
    expect(requestOrigin('https://a.com/page', 'https://a.com')).toBe('https://a.com');
    expect(requestOrigin('https://a.com/page', 'https://evil.com')).toBeNull();
    expect(requestOrigin('file:///x')).toBeNull();
  });
});

describe('permission mapping and evaluation', () => {
  it('maps Electron names to managed kinds; unknown names and device APIs are denied', () => {
    expect(mapElectronPermission('geolocation')).toEqual({ kind: 'managed', kinds: ['geolocation'] });
    expect(mapElectronPermission('notifications')).toEqual({ kind: 'managed', kinds: ['notifications'] });
    expect(mapElectronPermission('clipboard-read')).toEqual({ kind: 'managed', kinds: ['clipboard-read'] });
    expect(mapElectronPermission('clipboard-sanitized-write')).toEqual({ kind: 'managed', kinds: ['clipboard-write'] });
    expect(mapElectronPermission('media', ['video'])).toEqual({ kind: 'managed', kinds: ['camera'] });
    expect(mapElectronPermission('media', ['audio', 'video'])).toEqual({ kind: 'managed', kinds: ['microphone', 'camera'] });
    expect(mapElectronPermission('media', [])).toEqual({ kind: 'managed', kinds: ['camera', 'microphone'] });
    expect(mapElectronPermission('fullscreen')).toEqual({ kind: 'always' });
    for (const p of ['display-capture', 'midi', 'hid', 'usb', 'serial', 'openExternal', 'pointerLock', 'keyboardLock', 'sensors', 'idle-detection', 'whatever']) {
      expect(mapElectronPermission(p)).toEqual({ kind: 'deny' });
    }
  });
  it('evaluates stored decisions with defaults', () => {
    expect(evaluate(() => undefined, ['camera'])).toEqual({ result: 'ask', kinds: ['camera'] });
    expect(evaluate(() => undefined, ['clipboard-write'])).toEqual({ result: 'allow' });
    expect(evaluate((k) => (k === 'camera' ? 'allow' : undefined), ['camera', 'microphone'])).toEqual({ result: 'ask', kinds: ['microphone'] });
    expect(evaluate((k) => (k === 'camera' ? 'deny' : 'allow'), ['camera', 'microphone'])).toEqual({ result: 'deny' });
    expect(evaluate(() => 'allow', ['camera', 'microphone'])).toEqual({ result: 'allow' });
  });
});

function manager(answer: PromptAnswer | null | 'none', opts: { incognito?: boolean; store?: MemoryPermissionStore } = {}) {
  const asked: PromptRequest[] = [];
  const prompter: PermissionPrompter | null =
    answer === 'none' ? null : { ask: async (r) => { asked.push(r); return answer; } };
  const store = opts.store ?? new MemoryPermissionStore();
  return { m: new PermissionManager(store, { incognito: opts.incognito ?? false, prompter }), asked, store };
}
const req = (permission: string, url = 'https://site.example/page', extra: Record<string, unknown> = {}) => ({
  permission,
  requestingUrl: url,
  isMainFrame: true,
  wcId: 1,
  topUrl: url,
  ...extra,
});

describe('PermissionManager: requests', () => {
  it('denies by default when there is no prompt UI, and remembers nothing', async () => {
    const { m, store } = manager('none');
    expect(await m.request(req('geolocation'))).toBe(false);
    expect(store.list()).toEqual([]);
  });

  it('denies when the prompt gets no answer (timeout / closed), without remembering', async () => {
    const { m, store, asked } = manager(null);
    expect(await m.request(req('notifications'))).toBe(false);
    expect(asked).toHaveLength(1);
    expect(store.list()).toEqual([]);
  });

  it('allow + remember stores the decision per exact origin and kind; the next request does not prompt', async () => {
    const { m, store, asked } = manager({ decision: 'allow', remember: true });
    expect(await m.request(req('geolocation'))).toBe(true);
    expect(store.get('https://site.example', 'geolocation')).toBe('allow');
    expect(await m.request(req('geolocation'))).toBe(true);
    expect(asked).toHaveLength(1);
    // other origins (port, scheme, subdomain) are NOT covered by the decision
    for (const url of ['https://site.example:8443/', 'http://site.example/', 'https://www.site.example/']) {
      await m.request(req('geolocation', url));
    }
    expect(asked).toHaveLength(4);
  });

  it('block + remember is enforced without prompting again', async () => {
    const { m, asked } = manager({ decision: 'deny', remember: true });
    expect(await m.request(req('geolocation'))).toBe(false);
    expect(await m.request(req('geolocation'))).toBe(false);
    expect(asked).toHaveLength(1);
  });

  it('a choice without "remember" applies once and is not stored', async () => {
    const { m, store, asked } = manager({ decision: 'allow', remember: false });
    expect(await m.request(req('geolocation'))).toBe(true);
    expect(store.list()).toEqual([]);
    await m.request(req('geolocation'));
    expect(asked).toHaveLength(2);
  });

  it('media: asks only for the undecided kinds and stores each kind', async () => {
    const { m, store, asked } = manager({ decision: 'allow', remember: true });
    store.set('https://site.example', 'camera', 'allow');
    expect(await m.request(req('media', undefined, { mediaTypes: ['video', 'audio'] }))).toBe(true);
    expect(asked[0]!.kinds).toEqual(['microphone']);
    expect(store.get('https://site.example', 'microphone')).toBe('allow');
    store.set('https://site.example', 'camera', 'deny');
    expect(await m.request(req('media', undefined, { mediaTypes: ['video'] }))).toBe(false);
  });

  it('always allows fullscreen for http(s), never for other schemes; denies everything unmanaged', async () => {
    const { m, asked } = manager('none');
    expect(await m.request(req('fullscreen'))).toBe(true);
    expect(await m.request(req('fullscreen', 'file:///a.html'))).toBe(false);
    expect(await m.request(req('display-capture'))).toBe(false);
    expect(await m.request(req('midi'))).toBe(false);
    expect(await m.request(req('openExternal'))).toBe(false);
    expect(asked).toEqual([]);
  });

  it('clipboard-write is allowed by default, clipboard-read asks, and a stored deny wins', async () => {
    const { m, store, asked } = manager({ decision: 'deny', remember: false });
    expect(await m.request(req('clipboard-sanitized-write'))).toBe(true);
    expect(await m.request(req('clipboard-read'))).toBe(false);
    expect(asked.map((a) => a.kinds)).toEqual([['clipboard-read']]);
    store.set('https://site.example', 'clipboard-write', 'deny');
    expect(await m.request(req('clipboard-sanitized-write'))).toBe(false);
  });

  it('rejects invalid or mismatching origins', async () => {
    const { m, asked } = manager({ decision: 'allow', remember: true });
    expect(await m.request(req('geolocation', 'file:///x.html'))).toBe(false);
    expect(await m.request(req('geolocation', 'about:blank'))).toBe(false);
    expect(await m.request(req('geolocation', undefined, { requestingUrl: undefined }))).toBe(false);
    expect(await m.request(req('media', undefined, { mediaTypes: ['video'], securityOrigin: 'https://evil.example' }))).toBe(false);
    // main-frame request from a page that is not the one shown
    expect(await m.request(req('geolocation', 'https://site.example/', { topUrl: 'https://other.example/' }))).toBe(false);
    expect(asked).toEqual([]);
  });

  it('sub-frames are served only when they are same-origin with the top page', async () => {
    const { m, asked } = manager({ decision: 'allow', remember: true });
    expect(await m.request(req('geolocation', 'https://embed.example/', { isMainFrame: false, topUrl: 'https://site.example/' }))).toBe(false);
    expect(asked).toEqual([]);
    expect(await m.request(req('geolocation', 'https://site.example/frame', { isMainFrame: false, topUrl: 'https://site.example/' }))).toBe(true);
  });

  it('coalesces identical in-flight requests into one prompt', async () => {
    let release!: (a: PromptAnswer) => void;
    const ask = vi.fn(() => new Promise<PromptAnswer | null>((r) => (release = r)));
    const m = new PermissionManager(new MemoryPermissionStore(), { incognito: false, prompter: { ask } });
    const a = m.request(req('geolocation'));
    const b = m.request(req('geolocation'));
    expect(ask).toHaveBeenCalledTimes(1);
    release({ decision: 'allow', remember: false });
    expect(await Promise.all([a, b])).toEqual([true, true]);
  });

  it('a throwing prompter means deny', async () => {
    const m = new PermissionManager(new MemoryPermissionStore(), { incognito: false, prompter: { ask: () => Promise.reject(new Error('ui gone')) } });
    expect(await m.request(req('geolocation'))).toBe(false);
  });
});

describe('PermissionManager: synchronous check handler', () => {
  const chk = (permission: string, origin = 'https://site.example', extra: Record<string, unknown> = {}) => ({
    permission,
    requestingOrigin: origin,
    isMainFrame: true,
    topUrl: `${origin}/`,
    ...extra,
  });
  it('is true only for stored allows (and defaults that allow), never prompts', () => {
    const { m, store, asked } = manager({ decision: 'allow', remember: true });
    expect(m.check(chk('geolocation'))).toBe(false);
    store.set('https://site.example', 'geolocation', 'allow');
    expect(m.check(chk('geolocation'))).toBe(true);
    expect(m.check(chk('geolocation', 'https://other.example'))).toBe(false);
    expect(m.check(chk('clipboard-sanitized-write'))).toBe(true);
    expect(m.check(chk('fullscreen'))).toBe(true);
    expect(m.check(chk('usb'))).toBe(false);
    expect(m.check(chk('notifications', 'null'))).toBe(false);
    expect(asked).toEqual([]);
  });
  it('media checks use the media type; unknown type requires both', () => {
    const { m, store } = manager('none');
    store.set('https://site.example', 'camera', 'allow');
    expect(m.check(chk('media', undefined, { mediaType: 'video' }))).toBe(true);
    expect(m.check(chk('media', undefined, { mediaType: 'audio' }))).toBe(false);
    expect(m.check(chk('media', undefined, { mediaType: 'unknown' }))).toBe(false);
  });
});

describe('persistence: SQLite for normal sessions, memory only for incognito', () => {
  it('persistent decisions survive a new manager over the same database', async () => {
    const db = openMemoryDatabase();
    const repos = createRepositories(db);
    const first = new PermissionManager(repos.permissions, { incognito: false, prompter: { ask: async () => ({ decision: 'deny', remember: true }) } });
    expect(await first.request(req('geolocation'))).toBe(false);
    const second = new PermissionManager(createRepositories(db).permissions, { incognito: false, prompter: null });
    expect(second.list()).toEqual([{ origin: 'https://site.example', permission: 'geolocation', setting: 'deny' }]);
    expect(await second.request(req('geolocation'))).toBe(false);
  });

  it('remembered incognito decisions never touch the database', async () => {
    const db = openMemoryDatabase();
    const repos = createRepositories(db);
    const incognito = new PermissionManager(new MemoryPermissionStore(), { incognito: true, prompter: { ask: async () => ({ decision: 'allow', remember: true }) } });
    expect(await incognito.request(req('geolocation'))).toBe(true);
    expect(incognito.check({ permission: 'geolocation', requestingOrigin: 'https://site.example', isMainFrame: true, topUrl: 'https://site.example/' })).toBe(true);
    expect((db.prepare('SELECT COUNT(*) c FROM permissions').get() as { c: number }).c).toBe(0);
    expect(repos.permissions.list()).toEqual([]);
    // a second (normal) manager does not see it
    const normal = new PermissionManager(repos.permissions, { incognito: false, prompter: null });
    expect(normal.check({ permission: 'geolocation', requestingOrigin: 'https://site.example', isMainFrame: true, topUrl: 'https://site.example/' })).toBe(false);
  });

  it('management: set, list, revoke, revoke origin, clear all; invalid origins refused', () => {
    const repos = createRepositories(openMemoryDatabase());
    const m = new PermissionManager(repos.permissions, { incognito: false, prompter: null });
    m.setDecision('https://a.example/ignored/path', 'camera', 'allow');
    m.setDecision('https://a.example', 'microphone', 'deny');
    m.setDecision('http://b.example:8080', 'notifications', 'deny');
    expect(() => m.setDecision('file:///x', 'camera', 'allow')).toThrow();
    expect(m.list().map((e) => `${e.origin} ${e.permission} ${e.setting}`)).toEqual([
      'http://b.example:8080 notifications deny',
      'https://a.example camera allow',
      'https://a.example microphone deny',
    ]);
    m.revoke('https://a.example', 'camera');
    m.setDecision('https://a.example', 'camera', 'deny'); // upsert, not duplicate
    m.setDecision('https://a.example', 'camera', 'allow');
    expect(m.list().filter((e) => e.origin === 'https://a.example')).toHaveLength(2);
    m.revokeOrigin('https://a.example');
    expect(m.list()).toHaveLength(1);
    m.clearAll();
    expect(m.list()).toEqual([]);
  });
});

describe('PromptQueue', () => {
  const r = (wcId: number, origin = 'https://a.example'): PromptRequest => ({ origin, kinds: ['geolocation'], wcId, incognito: false });
  it('shows only the visible tab\'s prompt, one at a time, and resolves answers', async () => {
    const seen: (string | null)[] = [];
    const q = new PromptQueue((cur, queued) => seen.push(cur ? `${cur.wcId}:${queued}` : null));
    q.setVisible(1);
    const p1 = q.enqueue(r(1));
    const p2 = q.enqueue(r(1, 'https://b.example'));
    const p3 = q.enqueue(r(2));
    expect(q.current()?.origin).toBe('https://a.example');
    expect(seen.at(-1)).toBe('1:1');
    q.answer(q.current()!.id, { decision: 'allow', remember: true });
    expect(await p1).toEqual({ decision: 'allow', remember: true });
    expect(q.current()?.origin).toBe('https://b.example');
    q.setVisible(2);
    expect(q.current()?.wcId).toBe(2);
    q.answer(q.current()!.id, { decision: 'deny', remember: false });
    expect(await p3).toEqual({ decision: 'deny', remember: false });
    q.cancelFor(1);
    expect(await p2).toBeNull();
    expect(q.size).toBe(0);
  });
  it('times out to null and cancelAll denies everything', async () => {
    vi.useFakeTimers();
    try {
      const q = new PromptQueue(() => {}, 1000);
      q.setVisible(1);
      const p = q.enqueue(r(1));
      vi.advanceTimersByTime(1001);
      expect(await p).toBeNull();
      const a = q.enqueue(r(1));
      const b = q.enqueue(r(2));
      q.cancelAll();
      expect([await a, await b]).toEqual([null, null]);
      expect(q.answer('nope', { decision: 'allow', remember: false })).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('pop-up gate', () => {
  it('allows a pop-up right after a user gesture, blocks gesture-less ones and stale gestures', () => {
    let now = 1000;
    const m = new PermissionManager(new MemoryPermissionStore(), { incognito: false, prompter: null });
    const gate = new PopupGate(() => m, () => now);
    expect(gate.decide('tab-1', 'https://site.example/')).toBe('block');
    gate.recordGesture('tab-1');
    now += POPUP_GESTURE_WINDOW_MS - 1;
    expect(gate.decide('tab-1', 'https://site.example/')).toBe('allow');
    now += 2;
    expect(gate.decide('tab-1', 'https://site.example/')).toBe('block');
    expect(gate.decide('tab-2', 'https://site.example/')).toBe('block'); // gestures are per tab
  });
  it('stored site decisions override the gesture rule, per exact origin', () => {
    const m = new PermissionManager(new MemoryPermissionStore(), { incognito: false, prompter: null });
    const gate = new PopupGate(() => m, () => 1000);
    m.setDecision('https://site.example', 'popups', 'allow');
    expect(gate.decide('t', 'https://site.example/a')).toBe('allow');
    expect(gate.decide('t', 'https://site.example:8443/a')).toBe('block');
    m.setDecision('https://site.example', 'popups', 'deny');
    gate.recordGesture('t');
    expect(gate.decide('t', 'https://site.example/a')).toBe('block');
    expect(gate.decide('t', 'file:///x')).toBe('allow'); // no origin => no stored rule; the gesture just happened
  });
});
